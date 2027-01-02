-- NAS-PROTO-PODRIJETLO-SRV (blocker of WEB#1383, N-06/N-08; Ductus#2071): an
-- accepted teacher's suggestion bound to the revision that really holds it
-- (collaboration.suggestion_application, 20261223230000). The table and its
-- grants; the record of the application only in the transaction of the
-- acceptance, by the student owner, on the live state, once; a rolled back
-- acceptance leaves nothing; the binding at the evidence commit only to the
-- head revision of a supported segment whose canonical hashes are exactly the
-- recorded ones, once per revision; this is private correlation until that
-- exact revision's receipt is signed. The ranges then appear for the owner
-- and teacher, even after a later head; another signed receipt cannot unlock
-- them. A student's
-- ranges of origin cannot claim a teacher's suggestion; the retention delete.
-- Personas of institution.inc and evidence-acceptance.inc, all invented: Ana
-- writes doc-a in Vesna's course K1 (fak-a), Dora is another student of K1,
-- Marko teaches K2, Tomo writes doc-b in fak-b.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
\ir fixtures/suggestion-receipt-signing.inc
SELECT no_plan();

-- Invented live states before and after the suggestion (the database keeps
-- the bytes; the document rule is the edge's).
INSERT INTO ref VALUES
  ('b0', '{"nodes":[],"schemaVersion":1,"synthetic":"izmisljeni tekst prije"}'),
  ('b1', '{"nodes":[],"schemaVersion":1,"synthetic":"izmisljeni tekst poslije"}'),
  ('bx', '{"nodes":[],"schemaVersion":1,"synthetic":"izmisljeni tekst drukciji"}'),
  ('anchor', '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"prvi odlomak","prefix":"","suffix":" teksta","startHint":0,"endHint":12}'),
  ('node', '0f0e0d0c-0b0a-4000-8000-000000000001');
INSERT INTO ref SELECT 'h0', pg_temp.sha(val) FROM ref WHERE name = 'b0';
INSERT INTO ref SELECT 'h1', pg_temp.sha(val) FROM ref WHERE name = 'b1';
INSERT INTO ref SELECT 'hx', pg_temp.sha(val) FROM ref WHERE name = 'bx';

CREATE FUNCTION pg_temp.r(p_name text) RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT val FROM ref WHERE name = p_name
$$;
-- The 10-argument evidence acceptance; p_v4 picks the schema of the descriptor.
CREATE FUNCTION pg_temp.commit(p_request text, p_n integer, p_initial text, p_final text, p_v4 boolean,
  p_v3 boolean DEFAULT false)
RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.ask('ana', format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, %L::jsonb)',
    'pkg-a', p_request, p_n - 1, pg_temp.sha(p_initial), pg_temp.sha(p_final),
    jsonb_set(pg_temp.descriptor(p_segment => 'segment-a-' || p_n, p_sequence_from => p_n, p_sequence_to => p_n,
        p_hash => repeat(p_n::text, 64),
        p_predecessor => CASE WHEN p_n = 1 THEN NULL ELSE repeat((p_n - 1)::text, 64) END),
      '{evidenceSchema}',
      to_jsonb(CASE WHEN p_v4 THEN 'ductus-evidence-segment-v4'
                   WHEN p_v3 THEN 'ductus-evidence-segment-v3' ELSE 'ductus-evidence-segment-v2' END)),
    repeat(p_n::text, 64), 'synthetic://pkg-a/' || p_request, p_final,
    CASE WHEN p_v4 THEN '[]' END))
$$;
CREATE FUNCTION pg_temp.suggest(p_text text) RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.ask('vesna', format('SELECT collaboration.create_suggestion(%L, %L::jsonb, %L, %L)::text',
    'doc-a', pg_temp.r('anchor'), p_text, pg_temp.r('h0')))
$$;
CREATE FUNCTION pg_temp.decide(p_actor text, p_id text, p_action text) RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT live_hash FROM collaboration.decide_suggestion(%L::uuid, %L)', p_id, p_action))
$$;
CREATE FUNCTION pg_temp.record(p_actor text, p_id text, p_base text DEFAULT NULL, p_result text DEFAULT NULL,
  p_node text DEFAULT NULL, p_start integer DEFAULT 0, p_end integer DEFAULT 5) RETURNS text
LANGUAGE sql VOLATILE AS $$
  SELECT coalesce(nullif(pg_temp.ask(p_actor, format(
    'SELECT collaboration.record_suggestion_application(%L::uuid, %L, %L, %L, %s, %s)::text',
    p_id, coalesce(p_base, pg_temp.r('h0')), coalesce(p_result, pg_temp.r('h1')),
    coalesce(p_node, pg_temp.r('node')), p_start, p_end)), ''), 'recorded')
$$;
CREATE FUNCTION pg_temp.bind(p_actor text, p_revision bigint, p_doc text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT collaboration.bind_suggestion_application(%L, %s)::text', p_doc, p_revision))
$$;
CREATE FUNCTION pg_temp.ranges(p_actor text, p_revision bigint, p_doc text DEFAULT 'doc-a') RETURNS text
LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT coalesce(string_agg(concat_ws(':', suggestion_id = {s1}::uuid, node_id, range_start, range_end), ','), 'none')
          FROM collaboration.suggestion_origin_ranges(%L, %s) $q$, p_doc, p_revision))
$$;
CREATE FUNCTION pg_temp.applications() RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT coalesce(string_agg(concat_ws('|', s.text, a.revision, a.range_start, a.range_end), ';' ORDER BY s.seq), 'none')
    FROM collaboration.suggestion_application a JOIN collaboration.suggestion s ON s.id = a.suggestion_id
$$;
CREATE FUNCTION pg_temp.replay(p_actor text) RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT coalesce(string_agg(concat_ws(':', suggestion_id = {s1}::uuid,
      segment_hash = repeat('2', 64), revision, before_revision, author_role), ',' ORDER BY revision), 'none')
      FROM app.read_replay_suggestions('doc-a') $q$)
$$;

-- 1. Catalogue: forced RLS, only the owner's policy, no runtime grant; the
-- three definer RPCs only for the web role, the evidence helper only for the
-- identity role.
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND c.relowner = 'ductus_identity'::regrole
    AND ARRAY(SELECT p.policyname::text FROM pg_policies p
      WHERE p.schemaname = 'collaboration' AND p.tablename = 'suggestion_application'
        AND p.roles = ARRAY['ductus_identity'::name] AND p.cmd = 'ALL') = ARRAY['suggestion_application_owner']
    AND NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'ductus\_%' AND r.rolname <> 'ductus_identity'
        AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
    AND NOT has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'suggestion_application: forced RLS, the owner''s policy alone, no runtime grant')
  FROM pg_class c WHERE c.oid = 'collaboration.suggestion_application'::regclass;
SELECT bag_eq($$ SELECT p.oid::regprocedure::text, r.rolname::text FROM pg_proc p CROSS JOIN pg_roles r
    WHERE p.oid IN ('collaboration.record_suggestion_application(uuid,text,text,text,integer,integer)'::regprocedure,
                    'collaboration.bind_suggestion_application(text,bigint)'::regprocedure,
                    'collaboration.suggestion_origin_ranges(text,bigint)'::regprocedure,
                    'app.suggestion_revision_hashes(text,bigint)'::regprocedure,
                    'app.suggestion_revision_signed(text,bigint)'::regprocedure)
      AND p.prosecdef AND r.rolname LIKE 'ductus\_%' AND NOT r.rolcanlogin AND r.oid <> p.proowner
      AND has_function_privilege(r.oid, p.oid, 'EXECUTE') $$,
  $$ VALUES ('collaboration.record_suggestion_application(uuid,text,text,text,integer,integer)', 'ductus_app'),
            ('collaboration.bind_suggestion_application(text,bigint)', 'ductus_app'),
            ('collaboration.suggestion_origin_ranges(text,bigint)', 'ductus_app'),
            ('app.suggestion_revision_hashes(text,bigint)', 'ductus_identity'),
            ('app.suggestion_revision_signed(text,bigint)', 'ductus_identity') $$,
  'the RPCs are definers for the web role alone; the evidence helper for the identity role alone');
SELECT ok(NOT has_function_privilege('public', 'collaboration.record_suggestion_application(uuid,text,text,text,integer,integer)', 'EXECUTE')
      AND NOT has_function_privilege('public', 'collaboration.bind_suggestion_application(text,bigint)', 'EXECUTE')
      AND NOT has_function_privilege('public', 'collaboration.suggestion_origin_ranges(text,bigint)', 'EXECUTE')
      AND NOT has_function_privilege('public', 'app.suggestion_revision_hashes(text,bigint)', 'EXECUTE')
      AND NOT has_function_privilege('public', 'app.suggestion_revision_signed(text,bigint)', 'EXECUTE'),
  'and nothing for PUBLIC');
SELECT is((SELECT format('%s|%s|%s|%s', proowner::regrole, prosecdef, provolatile, 'search_path=""' = ANY (proconfig))
    FROM pg_proc WHERE oid = 'app.suggestion_revision_signed(text,bigint)'::regprocedure),
  'ductus_evidence|t|s|t', 'the signed-receipt helper is evidence-owned, STABLE, SECURITY DEFINER with an empty path');
SELECT ok(NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE')
  AND NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE'),
  'the publication migration leaves no schema create privilege');

-- Fixture: revision 1 is the live state b0 (a v4 segment), Ana publishes it,
-- Vesna suggests three texts on it.
SELECT is(pg_temp.commit('rq-1', 1, repeat('a', 64), pg_temp.r('b0'), true), 'reserved', 'fixture: revision 1 is b0');
SELECT is(split_part(pg_temp.ask('ana', format('SELECT outcome FROM collaboration.publish_live_state(%L, NULL, %L)',
  'doc-a', pg_temp.r('b0'))), '|', 1), 'accepted', 'fixture: Ana publishes b0 as her live state');
INSERT INTO ref SELECT 's1', pg_temp.suggest('drugi odlomak');
INSERT INTO ref SELECT 's2', pg_temp.suggest('treci odlomak');
INSERT INTO ref SELECT 's3', pg_temp.suggest('cetvrti odlomak');
SELECT ok(pg_temp.r('s1') ~ '^[0-9a-f-]{36}$' AND pg_temp.r('s2') ~ '^[0-9a-f-]{36}$'
  AND pg_temp.r('s3') ~ '^[0-9a-f-]{36}$', 'fixture: three suggestions');

-- 2. A pending suggestion has no application: accepted is decided first.
SELECT is(pg_temp.record('ana', pg_temp.r('s1')), 'ZD409: not allowed', 'a pending suggestion takes no application');

-- 3. Rollback: an acceptance rolled back leaves neither decision nor application.
-- (The outcome inside the savepoint goes to a psql variable, which the
-- rollback does not undo, unlike pgTAP's own results.)
SAVEPOINT before_accept;
SELECT pg_temp.decide('ana', pg_temp.r('s1'), 'accept') = pg_temp.r('h0')
   AND pg_temp.record('ana', pg_temp.r('s1')) = 'recorded'
   AND pg_temp.applications() = 'drugi odlomak|0|5' AS inside_ok \gset
ROLLBACK TO SAVEPOINT before_accept;
SELECT ok(:'inside_ok'::boolean, 'inside the transaction Ana accepted s1 and recorded its application');
SELECT is(pg_temp.applications(), 'none', 'a rolled back acceptance leaves no application');
SELECT is((SELECT state FROM collaboration.suggestion WHERE id = pg_temp.r('s1')::uuid), 'pending',
  'and the suggestion stays pending');

-- 4. Who records: only the student owner; then the input rule.
SELECT is(pg_temp.decide('ana', pg_temp.r('s1'), 'accept'), pg_temp.r('h0'), 'Ana accepts s1 again');
SELECT is(pg_temp.record('vesna', pg_temp.r('s1')), 'ZD403: forbidden', 'the teacher records nothing');
SELECT is(pg_temp.record('dora', pg_temp.r('s1')), 'ZD404: not found', 'another student of the course: not found');
SELECT is(pg_temp.record('marko', pg_temp.r('s1')), 'ZD404: not found', 'a teacher of another course: not found');
SELECT is(pg_temp.record('tomo', pg_temp.r('s1')), 'ZD404: not found', 'another institution: not found');
SELECT is(pg_temp.record('ana', '00000000-0000-4000-8000-00000000abcd'), 'ZD404: not found', 'an unknown suggestion: not found');
SELECT is(pg_temp.record('ana', pg_temp.r('s1'), p_base => 'x'), 'ZD422: invalid input', 'a malformed base hash');
SELECT is(pg_temp.record('ana', pg_temp.r('s1'), p_result => pg_temp.r('h0')), 'ZD422: invalid input', 'a result equal to its base');
SELECT is(pg_temp.record('ana', pg_temp.r('s1'), p_node => '0f0e0d0c-0b0a-4000-8000-000000000002'), 'ZD422: invalid input',
  'a node other than the anchor''s');
SELECT is(pg_temp.record('ana', pg_temp.r('s1'), p_start => 4, p_end => 3), 'ZD422: invalid input', 'a range ending before its start');
SELECT is(pg_temp.record('ana', pg_temp.r('s1'), p_start => -1), 'ZD422: invalid input', 'a negative offset');
SELECT is(pg_temp.record('ana', pg_temp.r('s1'), p_base => pg_temp.r('hx')), 'ZD409: conflict', 'a base other than the live state');
SELECT is(pg_temp.applications(), 'none', 'none of them wrote anything');

-- 5. Accepted in an earlier transaction: never recorded afterwards.
SET LOCAL ROLE ductus_identity;
UPDATE collaboration.suggestion SET decided_at = transaction_timestamp() - interval '1 hour' WHERE id = pg_temp.r('s1')::uuid;
RESET ROLE;
SELECT is(pg_temp.record('ana', pg_temp.r('s1')), 'ZD409: not allowed', 'an acceptance of an earlier transaction takes no application');
SET LOCAL ROLE ductus_identity;
UPDATE collaboration.suggestion SET decided_at = statement_timestamp() WHERE id = pg_temp.r('s1')::uuid;
RESET ROLE;

-- 6. The application, once.
SELECT is(pg_temp.record('ana', pg_temp.r('s1')), 'recorded', 'Ana''s edge records how s1 applies to b0');
SELECT is(pg_temp.record('ana', pg_temp.r('s1')), 'ZD409: not allowed', 'a retry records nothing more');
SELECT is(pg_temp.applications(), 'drugi odlomak|0|5', 'one unbound application');

-- 7. A rejected suggestion takes no application.
SELECT is(pg_temp.decide('ana', pg_temp.r('s2'), 'reject'), NULL, 'Ana rejects s2');
SELECT is(pg_temp.record('ana', pg_temp.r('s2')), 'ZD409: not allowed', 'a rejected suggestion takes no application');

-- 8. The binding: only the head revision of a supported segment whose canonical
-- hashes are exactly the recorded base and result.
SELECT is(pg_temp.bind('ana', 1), '0', 'revision 1 (b0 from another text) binds nothing');
-- v3 has the same publication rule. Roll the fixture back so the v2 and v4
-- paths below keep their independent hashes, head and ownership assertions.
SAVEPOINT before_v3_commit;
SELECT pg_temp.commit('rq-v3', 2, pg_temp.r('b0'), pg_temp.r('b1'), false, true) = 'reserved'
  AND pg_temp.bind('ana', 2) = '1' AS v3_candidate \gset
SELECT pg_temp.ranges('ana', 2) = 'none' AND pg_temp.ranges('vesna', 2) = 'none' AS v3_pending \gset
SELECT pg_temp.replay('ana') AS v3_replay_ana_pending, pg_temp.replay('vesna') AS v3_replay_vesna_pending \gset
SELECT pg_temp.sign_suggestion_receipt('ana', 'rq-v3') = 'signed'
  AND pg_temp.ranges('ana', 2) = 't:' || pg_temp.r('node') || ':0:5'
  AND pg_temp.ranges('vesna', 2) = 't:' || pg_temp.r('node') || ':0:5' AS v3_signed \gset
SELECT pg_temp.replay('ana') AS v3_replay_ana_signed, pg_temp.replay('vesna') AS v3_replay_vesna_signed \gset
SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 2) $$) AS v3_submit_request \gset
SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.r('h1'))) AS v3_submitted \gset
SELECT pg_temp.replay('vesna') AS v3_replay_vesna_submitted \gset
ROLLBACK TO SAVEPOINT before_v3_commit;
SELECT ok(:'v3_candidate'::boolean, 'a supported v3 segment captures the exact private candidate');
SELECT ok(:'v3_pending'::boolean, 'neither role reads a pending v3 candidate');
SELECT ok(:'v3_signed'::boolean, 'both roles read v3 only after its own receipt is attached');
SELECT is(:'v3_replay_ana_pending'::text, 'none', 'Ana reads no v3 replay event while the exact receipt is pending');
SELECT is(:'v3_replay_vesna_pending'::text, 'none', 'Vesna reads no v3 replay event while the exact receipt is pending');
SELECT is(:'v3_replay_ana_signed'::text, 't:t:2:1:teacher', 'Ana reads the exact v3 suggestion and segment after attachment');
SELECT is(:'v3_replay_vesna_signed'::text, 'none', 'Vesna cannot replay the signed v3 event in a private draft');
SELECT is(:'v3_submit_request'::text, 'requested', 'fixture: Ana requests submission of the signed v3 revision');
SELECT is(:'v3_submitted'::text, 'recorded', 'fixture: Ana submits the signed v3 revision');
SELECT is(:'v3_replay_vesna_submitted'::text, 't:t:2:1:teacher', 'Vesna reads the exact signed v3 suggestion and segment after submission');
SELECT is(pg_temp.commit('rq-2', 2, pg_temp.r('b0'), pg_temp.r('b1'), false), 'reserved', 'revision 2: b0 to b1 in a v2 segment');
-- The v2 entry is the ordinary editor's real wire form, including on v4
-- documents. Roll its successful binding back to exercise the old v4 cases
-- below independently, with their original failure and authority assertions.
SAVEPOINT before_v2_binding;
SELECT pg_temp.bind('ana', 2) = '1' AS v2_candidate \gset
SELECT pg_temp.ranges('ana', 2) = 'none' AND pg_temp.ranges('vesna', 2) = 'none' AS v2_pending \gset
SELECT pg_temp.sign_suggestion_receipt('ana', 'rq-2') = 'signed'
  AND pg_temp.ranges('ana', 2) = 't:' || pg_temp.r('node') || ':0:5'
  AND pg_temp.ranges('vesna', 2) = 't:' || pg_temp.r('node') || ':0:5' AS v2_bound \gset
ROLLBACK TO SAVEPOINT before_v2_binding;
SELECT ok(:'v2_candidate'::boolean, 'a supported v2 segment captures the exact private candidate');
SELECT ok(:'v2_pending'::boolean, 'neither role reads a pending v2 candidate');
SELECT ok(:'v2_bound'::boolean, 'both roles read v2 only after its own receipt is attached');
SELECT is(pg_temp.commit('rq-3', 3, pg_temp.r('b1'), pg_temp.r('b0'), true), 'reserved', 'revision 3: back to b0, v4');
SELECT is(pg_temp.bind('ana', 3), '0', 'other hashes bind nothing');
SELECT is(pg_temp.commit('rq-4', 4, pg_temp.r('b0'), pg_temp.r('bx'), true), 'reserved', 'revision 4: b0 to another text, v4');
SELECT is(pg_temp.bind('ana', 4), '0', 'the same base with another result binds nothing');
SELECT is(pg_temp.commit('rq-5', 5, pg_temp.r('bx'), pg_temp.r('b0'), true), 'reserved', 'revision 5: back to b0, v4');
SELECT is(pg_temp.commit('rq-6', 6, pg_temp.r('b0'), pg_temp.r('b1'), true), 'reserved', 'revision 6: b0 to b1, v4');
SELECT is(pg_temp.bind('vesna', 6), '0', 'the teacher binds nothing');
SELECT is(pg_temp.bind('dora', 6), '0', 'another student binds nothing');
SELECT is(pg_temp.bind('tomo', 6), '0', 'another institution binds nothing');
SELECT is(pg_temp.bind('ana', 2), '0', 'a revision that is not the head binds nothing');
SELECT is(pg_temp.applications(), 'drugi odlomak|0|5', 'still unbound');
-- A fault inside the binding is contained by the function itself (the
-- caller's withActor allows no savepoint): 0, the transaction goes on.
SET LOCAL ROLE ductus_identity;
ALTER TABLE collaboration.suggestion_application ADD CONSTRAINT test_no_binding CHECK (revision IS NULL) NOT VALID;
RESET ROLE;
SELECT is(pg_temp.bind('ana', 6), '0', 'a binding that fails inside answers 0 and raises nothing');
SELECT is(pg_temp.applications(), 'drugi odlomak|0|5', 'and leaves the application unbound');
SET LOCAL ROLE ductus_identity;
ALTER TABLE collaboration.suggestion_application DROP CONSTRAINT test_no_binding;
RESET ROLE;
SELECT is(pg_temp.bind('ana', 6), '1', 'revision 6 binds the application');
SELECT is(pg_temp.bind('ana', 6), '0', 'a retry binds nothing more');
SELECT is(pg_temp.applications(), 'drugi odlomak|6|0|5', 'bound to revision 6, once');

-- 9. Private correlation is not publication. Sign an earlier equal result,
-- a receipt of another institution/document and then a later package head.
-- None is the pending target's own receipt.
SELECT is(pg_temp.ranges(a.name, 6), 'none', a.name || ' reads no range while revision 6 is pending')
FROM (VALUES ('ana'), ('vesna')) a(name);
SELECT is(pg_temp.sign_suggestion_receipt('ana', 'rq-2'), 'signed', 'an earlier equal result is signed');
SELECT is(pg_temp.ranges(a.name, 6), 'none', a.name || ' cannot substitute an earlier signed equal result')
FROM (VALUES ('ana'), ('vesna')) a(name);
SELECT is(pg_temp.call('tomo', 'pkg-b', 'rq-foreign',
  pg_temp.descriptor(p_package => 'pkg-b', p_document => 'doc-b', p_segment => 'segment-b-1', p_hash => repeat('b', 64)),
  0, repeat('c', 64), pg_temp.r('b1'), repeat('b', 64)), 'reserved', 'another institution commits the same result');
SELECT is(pg_temp.sign_suggestion_receipt('tomo', 'rq-foreign', 'pkg-b', 'suggestion-key-b'), 'signed',
  'the foreign work signs its own receipt');
SELECT is(pg_temp.ranges(a.name, 6), 'none', a.name || ' cannot substitute a signed receipt of another work and institution')
FROM (VALUES ('ana'), ('vesna')) a(name);
SAVEPOINT before_later_head;
SELECT pg_temp.commit('rq-later', 7, pg_temp.r('b1'), pg_temp.r('b1'), true) = 'reserved'
  AND pg_temp.sign_suggestion_receipt('ana', 'rq-later') = 'signed' AS later_signed \gset
SELECT pg_temp.ranges('ana', 6) = 'none' AND pg_temp.ranges('vesna', 6) = 'none' AS later_hidden \gset
SELECT pg_temp.sign_suggestion_receipt('ana', 'rq-6') = 'signed'
  AND pg_temp.sign_suggestion_receipt('ana', 'rq-6') = 'already_signed'
  AND pg_temp.bind('ana', 6) = '0'
  AND pg_temp.applications() = 'drugi odlomak|6|0|5' AS historical_signed \gset
SELECT pg_temp.ranges('ana', 6) = 't:' || pg_temp.r('node') || ':0:5'
  AND pg_temp.ranges('vesna', 6) = 't:' || pg_temp.r('node') || ':0:5' AS historical_ranges \gset
ROLLBACK TO SAVEPOINT before_later_head;
SELECT ok(:'later_signed'::boolean, 'a later package head with the same result is signed');
SELECT ok(:'later_hidden'::boolean, 'a later signed equal head does not publish the pending target');
SELECT ok(:'historical_signed'::boolean, 'signing the exact historical target and retrying never rebinds it');
SELECT ok(:'historical_ranges'::boolean, 'both roles read the exact signed target after a later head');
SELECT is(pg_temp.sign_suggestion_receipt('ana', 'rq-6'), 'signed', 'the exact v4 target is signed for the remaining checks');
SELECT is(pg_temp.ask_as('ductus_identity', 'ana', $$ SELECT app.suggestion_revision_signed('doc-a', 6)::text $$),
  'true', 'the private helper proves the signed exact revision in its caller institution');
SELECT is(pg_temp.ask_as('ductus_identity', 'tomo', $$ SELECT app.suggestion_revision_signed('doc-a', 6)::text $$),
  'false', 'the private helper cannot read the signed revision of another institution');
-- The ranges: exactly revision 6, to the owner and the teacher of the work.
SELECT is(pg_temp.ranges('ana', 6), 't:' || pg_temp.r('node') || ':0:5', 'Ana reads the range of revision 6');
SELECT is(pg_temp.ranges('vesna', 6), 't:' || pg_temp.r('node') || ':0:5', 'Vesna reads the same range');
SELECT is(pg_temp.ranges('ana', 5), 'none', 'revision 5 holds no range');
SELECT is(pg_temp.ranges('ana', 2), 'none', 'nor revision 2, whose separate binding was rolled back');
SELECT is(pg_temp.ranges('ana', 7), 'none', 'nor a revision that does not exist');
SELECT is(pg_temp.ranges('dora', 6), 'ZD404: not found', 'another student: not found');
SELECT is(pg_temp.ranges('marko', 6), 'ZD404: not found', 'a teacher of another course: not found');
SELECT is(pg_temp.ranges('tomo', 6), 'ZD404: not found', 'another institution: not found');
SELECT is(pg_temp.ranges('ana', 6, 'doc-nema'), 'ZD404: not found', 'an unknown work: not found');
SELECT is(pg_temp.ranges('ana', -1), 'ZD422: invalid input', 'a negative revision is invalid');
-- A suggestion accepted but never recorded (as before this migration) binds nothing.
SELECT is(pg_temp.decide('ana', pg_temp.r('s3'), 'accept'), pg_temp.r('h0'), 'Ana accepts s3 without a record');
SELECT is(pg_temp.commit('rq-7', 7, pg_temp.r('b1'), pg_temp.r('b0'), true), 'reserved', 'revision 7');
SELECT is(pg_temp.bind('ana', 7), '0', 'an acceptance without its application binds nothing');

-- 10. A student's ranges of origin cannot claim a teacher's suggestion.
SELECT ok(pg_temp.ask('ana', format('SELECT app.work_origin_segments_record(%L, 6, %L::jsonb, NULL, NULL)::text', 'doc-a',
    jsonb_build_array(jsonb_build_object('blockId', pg_temp.r('node'), 'start', 0, 'end', 5, 'kind', k))))
  ~ '^ZD4', 'a student''s range of kind ' || k || ' is refused')
  FROM unnest(ARRAY['teacher_suggestion', 'teacher-suggestion', 'mentor_suggestion', 'applied-suggestion']) k;

-- 11. The retention delete removes the applications with the suggestions.
SET LOCAL ROLE ductus_retention;
SELECT collaboration.delete_revision_requests('doc-a', pg_temp.id('fak_a'));
RESET ROLE;
SELECT is(pg_temp.applications(), 'none', 'the retention delete removes the applications of the work');

SELECT * FROM finish();
ROLLBACK;
