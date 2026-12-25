-- IP-6 (docs/contracts/work-team-v1.md, "Dohvat promjena"): the changes of a team's shared document
-- after a revision. Personas of institution.inc and evidence-acceptance.inc on Z1 of K1: Ana holds
-- doc-a and wrote revision 1 alone, Dora joins her team, Boris is in another one, Iva in none.
-- Names and texts are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 2, pg_temp.id(s.who), pg_temp.id('fak_a') FROM (VALUES ('dora'), ('boris')) AS s (who);
CREATE FUNCTION pg_temp.teams(p_enabled boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE ductus_identity;
  INSERT INTO institution.assignment_team_setting
    (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
  VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), p_enabled, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
  RESET ROLE;
END
$$;
CREATE FUNCTION pg_temp.team_of(p_student text) RETURNS uuid LANGUAGE sql AS $$
  SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id(p_student)
$$;
CREATE FUNCTION pg_temp.team(p_actor text, p_action text, p_team uuid DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT ''ok'' FROM app.team_action({z1}, %L, %L)', p_action, p_team))
$$;
CREATE FUNCTION pg_temp.commit(p_actor text, p_n integer, p_initial text, p_final text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
    'pkg-a', 'r-' || p_n, p_n - 1, pg_temp.sha(p_initial), pg_temp.sha(p_final),
    pg_temp.descriptor('pkg-a', 'doc-a', 'seg-' || p_n, p_n, p_n, 1, repeat(p_n::text, 64),
                       CASE WHEN p_n > 1 THEN repeat((p_n - 1)::text, 64) END, 100 + p_n, 'session-' || p_actor)::text,
    repeat(p_n::text, 64), 'synthetic://pkg-a/r-' || p_n, p_final))
$$;
-- A page in one line: the outcome, the head, the hash at the asked revision, then revision:hash:bytes:author.
CREATE FUNCTION pg_temp.since(p_actor text, p_from text, p_limit text DEFAULT '256', p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT concat_ws('' '', min(outcome), min(evidence_package_id), min(head_revision), left(min(head_segment_hash), 1), coalesce(left(min(base_segment_hash), 1), ''-''),
            coalesce(string_agg(concat_ws('':'', revision, left(segment_hash, 1), payload_bytes, given_name), '','' ORDER BY revision) FILTER (WHERE revision IS NOT NULL), ''none''))
       FROM app.team_document_changes_since(%L, %s, %s)', p_document, p_from, p_limit))
$$;
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), 'An', 'Probna'), (pg_temp.id('dora'), pg_temp.id('fak_a'), 'Do', 'Ogledna');

-- Before sharing: the work is Ana's own, and this read does not know it.
SELECT is(pg_temp.commit('ana', 1, repeat('a', 64), 'prvi'), 'reserved', 'Ana writes revision 1 alone');
CREATE TEMP TABLE hidden AS SELECT pg_temp.since('ana', '0', '256', 'doc-none') AS line;
GRANT SELECT ON hidden TO PUBLIC;
SELECT is((SELECT line FROM hidden), 'not_found - none', 'a document that is not there');
SELECT is(pg_temp.since('ana', '0'), (SELECT line FROM hidden), 'a work that is not a team''s is not found, not even by its owner');

SELECT pg_temp.teams(true);
SELECT is(pg_temp.team('ana', 'create'), 'ok', 'Ana creates a team');
SELECT is(pg_temp.team('dora', 'join', pg_temp.team_of('ana')), 'ok', 'Dora joins it');
SELECT is(pg_temp.team('boris', 'create'), 'ok', 'Boris has a team of his own');
SELECT is(pg_temp.since('dora', '0'), (SELECT line FROM hidden), 'nor by a team before it is shared');
SELECT is(pg_temp.ask('ana', 'SELECT outcome FROM app.open_student_work({z1}, true)') IN ('opened', 'existing'), true, 'Ana starts the shared document');
SELECT is(pg_temp.since('dora', '0'), 'found pkg-a 1 1 - 1:1:101:An', 'what was written before sharing is the holder''s');
SELECT is(pg_temp.commit('dora', 2, 'prvi', 'prvi drugi'), 'reserved', 'Dora writes revision 2');
SELECT is(pg_temp.commit('ana', 3, 'prvi drugi', 'treći'), 'reserved', 'Ana writes revision 3');
SELECT is(pg_temp.commit('dora', 4, 'treći', 'četvrti'), 'reserved', 'Dora writes revision 4');

-- The pages.
SELECT is(pg_temp.since(who, '0'), 'found pkg-a 4 4 - 1:1:101:An,2:2:102:Do,3:3:103:An,4:4:104:Do', who || ' reads all of it, each change with its author')
  FROM unnest(ARRAY['ana', 'dora']) AS w (who);
SELECT is(pg_temp.since('dora', '1'), 'found pkg-a 4 4 1 2:2:102:Do,3:3:103:An,4:4:104:Do', 'from the last change before sharing');
SELECT is(pg_temp.since('dora', '2'), 'found pkg-a 4 4 2 3:3:103:An,4:4:104:Do', 'from the first shared change');
SELECT is(pg_temp.since('dora', '0', '1'), 'found pkg-a 4 4 - 1:1:101:An', 'a page of one');
SELECT is(pg_temp.since('dora', '1', '2'), 'found pkg-a 4 4 1 2:2:102:Do,3:3:103:An', 'the next begins where it ended');
SELECT is(pg_temp.since('dora', '3', '2'), 'found pkg-a 4 4 3 4:4:104:Do', 'and the last holds what is left');
SELECT is(pg_temp.since('dora', '4'), 'found pkg-a 4 4 4 none', 'nothing is new at the head');
SELECT is(pg_temp.since('dora', n), 'ahead pkg-a 4 4 - none', 'a revision that is not there yet: ' || n)
  FROM unnest(ARRAY['5', '9007199254740991']) AS r (n);
SELECT is(pg_temp.ask('dora', $$ SELECT string_agg(DISTINCT concat_ws(':', author_id = {ana}, author_id = {dora}, institution_id = {fak_a}), ' ') FROM app.team_document_changes_since('doc-a', 0, 9) $$),
  'f:t:t t:f:t', 'the author is a person of the record, the institution the reader''s');

-- What is asked: no session comes first, then the input, then the right to read.
SELECT matches(pg_temp.since('dora', f, l), '^ZD422:', concat_ws(' ', 'no revision or limit:', f, l))
  FROM (VALUES ('-1', '1'), ('NULL', '1'), ('9007199254740992', '1'), ('0', '0'), ('0', '257'), ('0', 'NULL'), ('0', '-1')) AS v (f, l);
SELECT matches(pg_temp.since(who, f), '^ZD401:', who || ' has no session, revision ' || f) FROM unnest(ARRAY['0', '-1', '99']) AS r (f), unnest(ARRAY['anon', 'expired', 'closed']) AS w (who);

-- Everyone else gets one answer, whatever revision they ask from.
INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type, started_at, ended_at)
VALUES (gen_random_uuid(), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('ana'), 'master_thesis', now() - interval '30 days', NULL);
SELECT is(pg_temp.since(who, n), (SELECT line FROM hidden), what || ' finds nothing from ' || n)
  FROM (VALUES
    ('boris', 'a member of another team'),
    ('iva', 'an administrator of the institution'),
    ('vesna', 'the teacher of the course'),
    ('marko', 'the holder''s mentor'),
    ('tomo', 'a student of another institution'),
    ('petra', 'a teacher of another institution'),
    ('lea', 'an administrator of another institution')
  ) AS w (who, what), unnest(ARRAY['0', '2', '4', '5']) AS r (n);
SELECT is(pg_temp.since('dora', '0', '9', d), (SELECT line FROM hidden), 'an id that is none')
  FROM unnest(ARRAY['', ' doc-a', 'doc-a ', E'doc-a\n', repeat('d', 257), 'DOC-A', 'pkg-a']) AS i (d);

-- Leaving, coming back, and teams switched off.
SELECT is(pg_temp.team('dora', 'leave'), 'ok', 'Dora leaves the team');
SELECT is(pg_temp.since('dora', n), (SELECT line FROM hidden), 'a member who left finds nothing from ' || n)
  FROM unnest(ARRAY['0', '4', '5']) AS r (n);
SELECT is(pg_temp.since('ana', '3'), 'found pkg-a 4 4 3 4:4:104:Do', 'what they wrote keeps their name');
SELECT is(pg_temp.team('dora', 'join', pg_temp.team_of('ana')), 'ok', 'Dora joins again');
SELECT is(pg_temp.since('dora', '4'), 'found pkg-a 4 4 4 none', 'and reads again');
SELECT pg_temp.teams(false);
SELECT is(pg_temp.since('dora', '0'), (SELECT line FROM hidden), 'with teams off a member finds nothing');
SELECT is(pg_temp.since('ana', '4'), (SELECT line FROM hidden), 'nor does the holder');
SELECT pg_temp.teams(true);
SELECT is(pg_temp.since(who, '4'), 'found pkg-a 4 4 4 none', 'and ' || who || ' reads again with teams on')
  FROM unnest(ARRAY['ana', 'dora']) AS w (who);

-- A record that does not add up gives nothing. Each damage is undone.
CREATE FUNCTION pg_temp.damaged(p_sql text, p_from text DEFAULT '0') RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_line text;
BEGIN
  BEGIN
    SET LOCAL session_replication_role = replica;
    EXECUTE p_sql;
    v_line := pg_temp.since('dora', p_from);
    RAISE EXCEPTION USING ERRCODE = 'ZZ999';
  EXCEPTION WHEN SQLSTATE 'ZZ999' THEN NULL;
  END;
  RETURN v_line;
END
$$;
SELECT is(pg_temp.damaged(d, f), 'unavailable - none', what)
  FROM (VALUES
    ('a change is missing', $$DELETE FROM evidence.segment WHERE id = 'seg-3'$$, '0'),
    ('the change asked from is missing', $$DELETE FROM evidence.segment WHERE id = 'seg-3'$$, '3'),
    ('the last change is missing', $$DELETE FROM evidence.segment WHERE id = 'seg-4'$$, '3'),
    ('an author is missing', $$DELETE FROM evidence.segment_author WHERE segment_id = 'seg-3'$$, '0'),
    ('an author has another revision', $$UPDATE evidence.segment_author SET revision = 9 WHERE segment_id = 'seg-4'$$, '0'),
    ('an author from before the sharing', $$INSERT INTO evidence.segment_author SELECT 'seg-1', evidence_package_id, institution_id, document_id, 7, author_id FROM evidence.segment_author WHERE segment_id = 'seg-2'$$, '0'),
    ('a predecessor differs', $$UPDATE evidence.segment SET descriptor = jsonb_set(descriptor, '{predecessorSegmentHash}', to_jsonb(repeat('e', 64))) WHERE id = 'seg-3'$$, '2'),
    ('a hash differs', $$UPDATE evidence.segment SET segment_hash = repeat('f', 64), descriptor = jsonb_set(descriptor, '{segmentHash}', to_jsonb(repeat('f', 64))) WHERE id = 'seg-2'$$, '2'),
    ('the head differs', $$UPDATE evidence.package SET head_segment_hash = repeat('f', 64) WHERE id = 'pkg-a'$$, '3'),
    ('the head has no hash', $$UPDATE evidence.package SET head_segment_hash = NULL, head_receipt_id = NULL, last_sequence_to = 0 WHERE id = 'pkg-a'$$, '4'),
    ('the revision is ahead of the changes', $$UPDATE evidence.document SET current_revision = 5 WHERE id = 'doc-a'$$, '0'),
    ('a second record', $$INSERT INTO evidence.package SELECT (jsonb_populate_record(p, '{"id": "pkg-z"}')).* FROM evidence.package p WHERE id = 'pkg-a'$$, '0')
  ) AS v (what, d, f);
-- Once the document is erased there is nothing to tell apart from one that never was.
SELECT is(pg_temp.damaged($$
    DELETE FROM evidence.segment_author; DELETE FROM evidence.receipt; DELETE FROM evidence.segment;
    DELETE FROM evidence.package; DELETE FROM evidence.team_document; DELETE FROM evidence.document_revision;
    DELETE FROM evidence.document$$, f), (SELECT line FROM hidden), 'an erased document is not found from ' || f)
  FROM unnest(ARRAY['0', '4', '5']) AS r (f);
SELECT is(pg_temp.since('dora', '4'), 'found pkg-a 4 4 4 none', 'the record is whole again');

-- A submission that stands ends the list and its authors at the submitted revision, here 3.
CREATE FUNCTION pg_temp.submit() RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_request text := pg_temp.ask('dora', 'SELECT submission_request_id::text FROM app.request_submission(''doc-a'', 4)');
BEGIN
  RETURN pg_temp.ask('dora', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', v_request, pg_temp.sha('četvrti')));
END
$$;
SELECT is(pg_temp.submit(), 'recorded', 'Dora submits revision 4');
SELECT is(pg_temp.since('ana', '2'), 'found pkg-a 4 4 2 3:3:103:An,4:4:104:Do', 'submitted at the head, all of it is read');
SET LOCAL session_replication_role = replica;
UPDATE evidence.submission SET revision = 3;
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.since(who, '0'), 'found pkg-a 3 3 - 1:1:101:An,2:2:102:Do,3:3:103:An', 'nothing after the submitted revision, for ' || who)
  FROM unnest(ARRAY['ana', 'dora']) AS w (who);
SELECT is(pg_temp.since('dora', '2', '1'), 'found pkg-a 3 3 2 3:3:103:An', 'a page ends there too');
SELECT is(pg_temp.since('dora', '3'), 'found pkg-a 3 3 3 none', 'and nothing is new at it');
SELECT is(pg_temp.since('dora', '4'), 'ahead pkg-a 3 3 - none', 'a device that has a later one is told so, not that nothing is new');
SELECT is((SELECT r.head_segment_hash FROM app.process_summary_record('doc-a') r), repeat('3', 64), 'the replay ends at the same change');
SELECT is(pg_temp.damaged($$DELETE FROM evidence.receipt WHERE segment_id = 'seg-3'$$, '0'), 'unavailable - none', 'no receipt names the submitted revision');
SELECT is(pg_temp.damaged($$UPDATE evidence.submission SET revision = 9$$, '0'), 'unavailable - none', 'the submitted revision is not there');
SELECT is(pg_temp.damaged($$UPDATE evidence.submission SET revision = 1$$, '0'), 'found pkg-a 1 1 - 1:1:101:An', 'a submission from before the sharing ends at the holder''s change');
SELECT is(pg_temp.damaged($$
    WITH r AS (
      INSERT INTO evidence.submission_request
      SELECT (jsonb_populate_record(q, jsonb_build_object('id', gen_random_uuid(), 'attempt', q.attempt + 1, 'revision', 2))).*
        FROM evidence.submission_request q WHERE q.document_id = 'doc-a'
      RETURNING id)
    INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
      revision, artifact_hash, requested_at, due_at, recorded_at, request_due_at)
    SELECT r.id, s.institution_id, s.principal_id, s.assignment_id, s.assignment_version,
           2, s.artifact_hash, s.requested_at, s.due_at, s.recorded_at, s.request_due_at
      FROM evidence.submission s, r$$, '0'),
  'found pkg-a 2 2 - 1:1:101:An,2:2:102:Do', 'of two standing submissions the earlier revision ends it');
SELECT is(pg_temp.damaged($$
    INSERT INTO evidence.submission_return (submission_id, institution_id, principal_id, assignment_id, document_id, returned_by, comment)
    SELECT s.id, s.institution_id, s.principal_id, s.assignment_id, 'doc-a', gen_random_uuid(), 'Probna napomena' FROM evidence.submission s$$, '3'),
  'found pkg-a 4 4 3 4:4:104:Do', 'a submission returned for revision ends nothing');
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.signing_key
  (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
VALUES ('key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
        'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
        date_trunc('minute', now()) - interval '1 day');
INSERT INTO evidence.submission_withdrawal (id, submission_id, institution_id, principal_id, assignment_id,
  withdrawn_at, due_at, key_id, key_version, signed_at, receipt_payload, payload_digest_sha256)
SELECT gen_random_uuid(), s.id, s.institution_id, s.principal_id, s.assignment_id, now(), s.due_at, 'key-a', '1', now(), '{}', pg_temp.sha('{}')
  FROM evidence.submission s;
RESET ROLE;
SELECT is(pg_temp.since('dora', '4'), 'found pkg-a 4 4 4 none', 'after a withdrawal the same device goes on');
SELECT is(pg_temp.since('dora', '3'), 'found pkg-a 4 4 3 4:4:104:Do', 'and no change is left out');

-- Who may call what.
SELECT is((SELECT string_agg(g.grantee::text, ',' ORDER BY g.grantee::text) FROM information_schema.routine_privileges g
            WHERE g.routine_schema = 'app' AND g.routine_name = f AND g.grantee <> o), w, f || ' is called only by ' || w)
  FROM (VALUES ('team_document_changes_since', 'ductus_identity', 'ductus_app'),
               ('team_document_changes_page', 'ductus_evidence', 'ductus_identity')) AS v (f, o, w);
SELECT is((SELECT string_agg(DISTINCT p.provolatile::text || p.prosecdef::text || array_to_string(p.proconfig, ','), ' ') FROM pg_proc p
            WHERE p.pronamespace = 'app'::regnamespace AND p.proname IN ('team_document_changes_since', 'team_document_changes_page')),
  'strue' || 'search_path=""', 'both read one snapshot, with their owner''s rights and no search path');
SELECT matches(pg_temp.ask('dora', $$ SELECT outcome FROM app.team_document_changes_page('doc-a', {dora}, 0, 9) $$), '^42501:', 'the server cannot name the reader');
SELECT * FROM finish();
ROLLBACK;
