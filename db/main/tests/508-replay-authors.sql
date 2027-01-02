-- IP-13: who sent each segment of a record, for the replay with authors
-- (docs/contracts/replay-authors-v1.md). Personas of institution.inc and evidence-acceptance.inc
-- on Z1 of K1: Ana holds doc-a and wrote revision 1 alone, Dora joins her team, Boris is in
-- another one. Names and texts are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
ALTER TABLE institution.assignment ALTER COLUMN notice_template_version SET DEFAULT 4;
\ir fixtures/evidence-acceptance.inc
-- Start Z1 without the generic fixture's synthetic legacy rows. Only these
-- two team tests seed new acknowledgments through the real template-4 RPC.
DELETE FROM institution.notice_acknowledgment
 WHERE assignment_id = pg_temp.id('z1') AND notice_binding = 'legacy_unverified';
SELECT no_plan();

INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
SELECT is(pg_temp.ask(w, 'SELECT ''ok'' FROM institution.acknowledge_notice({z1}, 2, 4)'), 'ok',
          w || ' acknowledges the shared notice') FROM unnest(ARRAY['ana','dora','boris']) AS a(w);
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
-- The authors in one line, in chain order: hash:session:author:given name.
CREATE FUNCTION pg_temp.authors(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v text;
  r record;
BEGIN
  v := pg_temp.ask(p_actor, format(
    'SELECT coalesce(string_agg(concat_ws('':'', left(segment_hash, 1), session_id, author_id, coalesce(given_name, ''?'')), '','' ORDER BY ord), ''none'')
       FROM app.read_replay_authors(%L) WITH ORDINALITY AS a (segment_hash, session_id, accepted_at, author_id, given_name, family_name, ord)', p_document));
  FOR r IN SELECT * FROM ref LOOP v := replace(v, r.val, r.name); END LOOP;
  RETURN v;
END
$$;
-- Hash, session and minute without the author: what the replay without authors reads.
CREATE FUNCTION pg_temp.plain(p_actor text, p_function text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT coalesce(string_agg(concat_ws('' '', segment_hash, session_id, accepted_at), '','' ORDER BY ord), ''none'')
       FROM (SELECT segment_hash, session_id, accepted_at, row_number() OVER () AS ord FROM app.%I(''doc-a'')) AS s', p_function))
$$;
CREATE FUNCTION pg_temp.log_lines() RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(format('%s|%s|%s|%s', l.document_id, r.name, l.surface, l.reader_role) ORDER BY r.name, l.surface), '{}')
    FROM audit.access_log l JOIN ref r ON r.val = l.reader_id::text
$$;

-- 1. Catalogue.
SELECT is(
  (SELECT concat_ws('|', p.proowner::regrole, p.prosecdef::text, p.provolatile, (p.proconfig IS NOT NULL)::text) FROM pg_proc p WHERE p.oid = f::regprocedure),
  expected, f || ' runs as its owner with a pinned search path')
  FROM (VALUES ('app.read_replay_authors(text)', 'ductus_identity|true|v|true'),
               ('app.replay_author_hashes(text,boolean)', 'ductus_identity|true|s|true'),
               ('app.replay_author_notice(text)', 'ductus_identity|true|s|true'),
               ('app.replay_sender_starts(text,text[])', 'ductus_evidence|true|s|true'),
               ('app.replay_segment_authors(text,text[])', 'ductus_evidence|true|s|true')) AS v (f, expected);
SELECT ok(NOT has_schema_privilege(r, 'app', 'CREATE'), 'no CREATE is left on app for ' || r)
  FROM unnest(ARRAY['ductus_identity', 'ductus_evidence']) AS o (r);

-- 2. A work of one student: every segment is the holder's.
SELECT is(pg_temp.commit('ana', 1, repeat('a', 64), 'prvi'), 'reserved', 'Ana writes revision 1 alone');
-- Keep the teacher's solo opening out of the five-minute deduplication
-- window below. Verify it before rolling back only this read.
CREATE FUNCTION pg_temp.solo(p_actor text, p_submit boolean DEFAULT true) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  result text;
  requested text;
  recorded text;
BEGIN
  BEGIN
    IF p_actor = 'vesna' AND p_submit THEN
      requested := pg_temp.ask('ana', $q$ SELECT outcome FROM app.request_submission('doc-a',1) $q$);
      recorded := pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid,%L)',
        (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.sha('prvi')));
      IF requested IS DISTINCT FROM 'requested' OR recorded IS DISTINCT FROM 'recorded' THEN
        RAISE EXCEPTION 'solo submission request %, record %', requested, recorded;
      END IF;
    END IF;
    result := pg_temp.authors(p_actor);
    IF p_actor = 'vesna' AND pg_temp.log_lines() <> ARRAY['doc-a|vesna|replay|teacher'] THEN
      RAISE EXCEPTION 'missing teacher opening';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ999';
  EXCEPTION WHEN SQLSTATE 'ZZ999' THEN NULL;
  END;
  RETURN result;
END
$$;
SELECT is(pg_temp.solo('vesna', false), 'none', 'the teacher sees no authors on the private solo draft');
SELECT is(pg_temp.solo(w), '1:session-ana:ana:?', w || ' reads the holder as the author; a person without a name has none here')
  FROM unnest(ARRAY['ana', 'vesna']) AS a (w);
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), 'An', 'Probna'), (pg_temp.id('dora'), pg_temp.id('fak_a'), 'Do', 'Ogledna');
SELECT is(pg_temp.authors('ana'), '1:session-ana:ana:An', 'and with a name it is theirs');

CREATE FUNCTION pg_temp.proof(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, 'SELECT coalesce(app.replay_author_notice(''doc-a'')::text, ''-'')')
$$;
SELECT matches(pg_temp.ask('ana', $$SELECT app.replay_author_hashes('doc-a', false)::text$$), '^42501:',
               'the private cut is never available to the web role');
SELECT is(pg_temp.proof('ana'), '-', 'a solo replay carries no shared notice');

-- 3. The shared document.
SELECT pg_temp.teams(true);
SELECT is(pg_temp.team('ana', 'create'), 'ok', 'Ana creates a team');
SELECT is(pg_temp.team('dora', 'join', pg_temp.team_of('ana')), 'ok', 'Dora joins it');
SELECT is(pg_temp.team('boris', 'create'), 'ok', 'Boris has a team of his own');
SELECT is(pg_temp.ask('ana', 'SELECT outcome FROM app.open_student_work({z1}, true)') IN ('opened', 'existing'), true, 'Ana starts the shared document');
SELECT is(pg_temp.commit('dora', 2, 'prvi', 'prvi drugi'), 'reserved', 'Dora writes revision 2');
-- Verify a real submission cut in isolation, then keep the complete
-- four-segment record for the authorization and damaged-data cases below.
CREATE FUNCTION pg_temp.check_submission_cut() RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  v_result jsonb;
BEGIN
  BEGIN
    v_result := jsonb_build_object('request', pg_temp.ask('ana', 'SELECT outcome FROM app.request_submission(''doc-a'',2)'));
    v_result := v_result || jsonb_build_object('third', pg_temp.commit('ana', 3, 'prvi drugi', 'treći'));
    v_result := v_result || jsonb_build_object('fourth', pg_temp.commit('dora', 4, 'treći', 'četvrti'));
    v_result := v_result || jsonb_build_object('private_authors', pg_temp.authors('vesna'), 'private_proof', pg_temp.proof('vesna'));
    v_result := v_result || jsonb_build_object('record', pg_temp.ask('ana',
      format('SELECT outcome FROM app.record_submission(%L::uuid,%L)',
        (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.sha('prvi drugi'))));
    v_result := v_result || jsonb_build_object('authors', (
      SELECT jsonb_object_agg(w, pg_temp.authors(w)) FROM unnest(ARRAY['ana','dora','vesna']) AS a(w)
    ), 'same_cut', (
      SELECT jsonb_object_agg(w, pg_temp.plain(w, 'read_replay_authors') = pg_temp.plain(w, 'read_replay_sessions'))
        FROM unnest(ARRAY['ana','dora','vesna']) AS a(w)
    ));
    RAISE EXCEPTION USING ERRCODE = 'ZZ999';
  EXCEPTION WHEN SQLSTATE 'ZZ999' THEN NULL;
  END;
  RETURN v_result;
END
$$;
CREATE TEMP TABLE submission_cut AS SELECT pg_temp.check_submission_cut() AS result;
SELECT is(result->>'request', 'requested', 'the submission of revision 2 is requested') FROM submission_cut;
SELECT is(result->>'third', 'reserved', 'Ana writes revision 3 after the request') FROM submission_cut;
SELECT is(result->>'fourth', 'reserved', 'Dora writes revision 4 after the request') FROM submission_cut;
SELECT is(result->>'private_authors', 'none', 'the teacher sees no authors with only a pending team submission') FROM submission_cut;
SELECT is(result->>'private_proof', '-', 'the teacher sees no shared notice proof with only a pending submission') FROM submission_cut;
SELECT is(result->>'record', 'recorded', 'the submission of revision 2 is recorded') FROM submission_cut;
SELECT is(result->'authors'->>w, '1:session-ana:ana:An,2:session-dora:dora:Do', w || ' reads no author after the submitted revision')
  FROM submission_cut CROSS JOIN unnest(ARRAY['ana','dora','vesna']) AS a(w);
SELECT is(result->'same_cut'->>w, 'true', w || ' reads the same cut in both')
  FROM submission_cut CROSS JOIN unnest(ARRAY['ana','dora','vesna']) AS a(w);

SELECT is(pg_temp.commit('ana', 3, 'prvi drugi', 'treći'), 'reserved', 'Ana writes revision 3');
SELECT is(pg_temp.commit('dora', 4, 'treći', 'četvrti'), 'reserved', 'Dora writes revision 4');
CREATE TEMP TABLE whole AS SELECT '1:session-ana:ana:An,2:session-dora:dora:Do,3:session-ana:ana:An,4:session-dora:dora:Do'::text AS line;
GRANT SELECT ON whole TO PUBLIC;
-- Leaving, coming back and a new name while the team can still change.
SELECT is(pg_temp.team('dora', 'leave'), 'ok', 'Dora leaves the team');
SELECT is(pg_temp.proof('dora'), '-', 'leaving the team revokes the notice proof');
SELECT is(pg_temp.authors('dora'), 'none', 'a member who left reads nothing');
SELECT is(pg_temp.authors('ana'), (SELECT line FROM whole), 'what they wrote keeps their name');
UPDATE identity.person_name SET given_name = 'Nov' WHERE user_id = pg_temp.id('dora');
SELECT is(pg_temp.authors('ana'), replace((SELECT line FROM whole), ':Do', ':Nov'), 'a new name is the same person');
UPDATE identity.person_name SET given_name = 'Do' WHERE user_id = pg_temp.id('dora');
SELECT is(pg_temp.team('dora', 'join', pg_temp.team_of('ana')), 'ok', 'Dora joins again');

SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a',4) $$),
  'requested', 'Ana requests publication of all four segments');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid,%L)',
    (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.sha('četvrti'))),
  'recorded', 'the four-segment submission is recorded');
-- A notice check alone is not a replay opening (M10.4-P02).
SELECT is(pg_temp.proof(w), '4', w || ' receives only the template number')
  FROM unnest(ARRAY['ana', 'dora', 'vesna']) AS a (w);
SELECT is(pg_temp.proof('boris'), '-', 'another team receives no notice proof');
SELECT is(pg_temp.log_lines(), ARRAY[]::text[], 'checking notice coverage alone opened no work');
SELECT is(pg_temp.authors(w), (SELECT line FROM whole), w || ' reads who sent each segment, what was written before sharing is the holder''s')
  FROM unnest(ARRAY['ana', 'dora', 'vesna']) AS a (w);
SELECT is(pg_temp.ask('dora', $$ SELECT count(*)::text FROM app.read_replay_authors('doc-a') WHERE accepted_at !~ '^\d{4}-\d\d-\d\dT\d\d:\d\d(:00(\.0+)?)?Z$' $$), '0', 'the time is a minute, no finer');

-- 4. The same right to read as the replay without authors, for everyone.
INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type, started_at, ended_at)
VALUES (gen_random_uuid(), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('ana'), 'master_thesis', now() - interval '30 days', NULL);
SELECT is(pg_temp.plain(name, 'read_replay_authors'), pg_temp.plain(name, 'read_replay_sessions'), name || ' reads the segments the replay without authors gives them')
  FROM person ORDER BY name;
SELECT is(pg_temp.authors(w), 'none', w || ' reads nothing')
  FROM unnest(ARRAY['boris', 'iva', 'marko', 'nina', 'tomo', 'petra', 'lea']) AS a (w);
SELECT matches(pg_temp.authors(w), '^ZD401:', w || ' has no session') FROM unnest(ARRAY['anon', 'expired', 'closed']) AS a (w);
SELECT is(pg_temp.authors('ana', d), 'none', 'an id that is none')
  FROM unnest(ARRAY['doc-none', '', ' doc-a', 'doc-a ', E'doc-a\n', repeat('d', 257), 'DOC-A', 'pkg-a']) AS i (d);

SELECT is(pg_temp.proof(w), expected, w || ' sees only an authorized shared notice')
  FROM (VALUES ('ana','4'), ('dora','4'), ('vesna','4'), ('boris','-'), ('marko','-'),
               ('iva','-'), ('nina','-'), ('tomo','-'), ('petra','-'), ('lea','-')) AS a(w,expected);
SELECT matches(pg_temp.proof(w), '^ZD401:', w || ' cannot read the notice')
  FROM unnest(ARRAY['anon','expired','closed']) AS a(w);

-- 5. The access log: the teacher's opening, one entry for both reads; no student's and no refused one.
SELECT is(pg_temp.log_lines(), ARRAY['doc-a|vesna|replay|teacher'], 'the teacher''s read is in the log once');

-- 6. The helper stays in the session's institution and the document named.
SELECT is(pg_temp.ask_as('ductus_identity', w, format('SELECT count(*)::text FROM app.replay_segment_authors(%L, ARRAY[repeat(''1'', 64)])', d)), n, what)
  FROM (VALUES ('ana', 'doc-a', '1', 'the helper finds the segment'),
               ('tomo', 'doc-a', '0', 'not for an actor of another institution'),
               ('ana', 'doc-b', '0', 'nor in another document')) AS v (w, d, n, what);

-- The author and ordinary replay paths use the same permission even with teams off.
SELECT pg_temp.teams(false);
SELECT is(pg_temp.plain(w, 'read_replay_authors'), pg_temp.plain(w, 'read_replay_sessions'), 'with teams off ' || w || ' reads what the replay without authors gives')
  FROM unnest(ARRAY['ana', 'dora', 'vesna']) AS a (w);
SELECT pg_temp.teams(true);

-- 8. Names are hidden: the teacher reads none and no opening is logged; the students read as before.
CREATE TEMP TABLE logged AS SELECT count(*) AS n FROM audit.access_log;
INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), 'enabled', pg_temp.id('vesna'));
SELECT is(pg_temp.proof('vesna'), '-', 'the notice proof also follows anonymous grading');
SELECT is(pg_temp.authors('vesna'), 'none', 'while names are hidden the teacher reads no author');
SELECT is((SELECT count(*) FROM audit.access_log), (SELECT n FROM logged), 'and no opening is logged');
SELECT is(pg_temp.authors(w), (SELECT line FROM whole), w || ' reads as before') FROM unnest(ARRAY['ana', 'dora']) AS a (w);
SELECT is(pg_temp.ask('vesna', $$ SELECT created::text
    FROM collaboration.publish_assessment('doc-a',0,'[]','Izmišljeno obrazloženje.') $$),
  'true', 'the teacher publishes the assessment of the submitted revision');
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.put_work_grade('doc-a','4',NULL,true)::text $$),
  'true', 'the teacher publishes the grade');
SELECT matches(pg_temp.ask('vesna', 'SELECT collaboration.reveal_anonymous_grading({z1})::text'), '^(?!ZD)', 'the teacher reveals the names');
SELECT is(pg_temp.authors('vesna'), (SELECT line FROM whole), 'and reads the authors');

-- 9. A record that does not add up never names somebody else. Each damage is undone.
CREATE FUNCTION pg_temp.damaged(p_sql text, p_reader text DEFAULT 'ana', p_proof boolean DEFAULT false) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_line text;
BEGIN
  BEGIN
    SET LOCAL session_replication_role = replica;
    EXECUTE p_sql;
    v_line := CASE WHEN p_proof THEN pg_temp.proof(p_reader) ELSE pg_temp.authors(p_reader) END;
    RAISE EXCEPTION USING ERRCODE = 'ZZ999';
  EXCEPTION WHEN SQLSTATE 'ZZ999' THEN NULL;
  END;
  RETURN v_line;
END
$$;
SELECT is(pg_temp.damaged($$DELETE FROM identity.person_name WHERE given_name = 'Do'$$),
  replace((SELECT line FROM whole), ':Do', ':?'), 'a missing name stays missing, the row does not disappear');
-- From the first shared segment on, a missing author's row never becomes the holder.
SELECT is(pg_temp.damaged(format('DELETE FROM evidence.segment_author WHERE document_id = ''doc-a'' AND revision = %s', v.revision)),
  replace((SELECT line FROM whole), v.whole, v.damaged), 'segment ' || v.revision || ' without its row has no author; the others keep theirs')
  FROM (VALUES (2, '2:session-dora:dora:Do', '2:session-dora:?'),
               (3, '3:session-ana:ana:An', '3:session-ana:?'),
               (4, '4:session-dora:dora:Do', '4:session-dora:?')) AS v (revision, whole, damaged);

SELECT is(pg_temp.damaged($$DELETE FROM evidence.segment_author WHERE document_id = 'doc-a' AND revision = 3$$, 'vesna', true),
          '-', 'an unknown sender cannot support a grant to read names');

-- A missing first row must also fail the notice check. Removing all
-- sender rows does not turn the whole shared document into a solo work.
SELECT is(pg_temp.damaged($$DELETE FROM evidence.segment_author WHERE document_id = 'doc-a' AND revision = 2$$, w, true),
  '-', w || ' has no grant after losing the first author') FROM unnest(ARRAY['ana','dora','vesna']) AS a(w);
SELECT is(pg_temp.damaged($$DELETE FROM evidence.segment_author WHERE document_id = 'doc-a'$$),
  '1:session-ana:ana:An,2:session-dora:?,3:session-ana:?,4:session-dora:?', 'only the prior solo segment retains its owner');
SELECT is(pg_temp.damaged($$UPDATE evidence.team_document SET created_at=(SELECT accepted_at FROM evidence.segment
   WHERE document_id='doc-a' AND segment_hash=repeat('1',64)) WHERE document_id='doc-a'$$),
  replace((SELECT line FROM whole), '1:session-ana:ana:An', '1:session-ana:?'), 'equal timestamps never prove a solo prefix');
SELECT is(pg_temp.damaged($$UPDATE evidence.team_document SET created_at=(SELECT accepted_at FROM evidence.segment
   WHERE document_id='doc-a' AND segment_hash=repeat('1',64)) + interval '1 microsecond' WHERE document_id='doc-a'$$),
  (SELECT line FROM whole), 'the prior solo segment remains visible up to the boundary');
SELECT is(pg_temp.damaged($$UPDATE evidence.team_document SET created_at='infinity' WHERE document_id='doc-a';
   DELETE FROM evidence.segment_author WHERE document_id='doc-a' AND revision=3$$),
  replace((SELECT line FROM whole), '3:session-ana:ana:An', '3:session-ana:?'), 'time cannot override the order in the record');

-- A missing, old, unverified, incorrect or late acknowledgment never allows
-- even direct or repeated access. The ordinary replay is untouched.
WITH damage(scenario, statement) AS (VALUES
 ('old assignment', $$UPDATE institution.assignment SET notice_template_version=2 WHERE id=pg_temp.id('z1')$$),
 ('missing', $$DELETE FROM institution.notice_acknowledgment WHERE student_id=pg_temp.id('dora')$$),
 ('legacy', $$UPDATE institution.notice_acknowledgment SET notice_template_version=NULL,
       notice_fingerprint=NULL, notice_binding='legacy_unverified' WHERE student_id=pg_temp.id('dora')$$),
 ('old template', $$UPDATE institution.notice_acknowledgment SET notice_template_version=2 WHERE student_id=pg_temp.id('ana')$$),
 ('wrong fingerprint', $$UPDATE institution.notice_acknowledgment SET notice_fingerprint=repeat('a',64) WHERE student_id=pg_temp.id('dora')$$),
 ('late', $$UPDATE institution.notice_acknowledgment SET acknowledged_at=(SELECT min(accepted_at) FROM evidence.segment
       WHERE session_id='session-dora') + interval '1 microsecond' WHERE student_id=pg_temp.id('dora')$$)
)
SELECT is(pg_temp.damaged(statement,w,proof), expected, scenario || ': ' || w || ' cannot read ' || what)
  FROM damage CROSS JOIN unnest(ARRAY['ana','vesna','dora']) AS a(w)
  CROSS JOIN (VALUES (true, '-', 'proof'), (false, 'ZD404: not found', 'names')) AS b(proof,expected,what);

-- Revisions do not rewrite earlier acknowledgments. Every student must
-- acknowledge the new revision to view names, including a returning sender.
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by)
SELECT assignment_id, 3, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
       evidence_profile, import_allowed, created_by FROM institution.assignment_version
 WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
UPDATE institution.assignment SET current_version=3 WHERE id=pg_temp.id('z1');
SELECT is(pg_temp.proof('vesna'), '4', 'the original grants still cover both senders');
SELECT is(pg_temp.proof('ana'), '-', 'an earlier grant does not cover a reader on a later revision');
SELECT is(pg_temp.ask('ana', 'SELECT ''ok'' FROM institution.acknowledge_notice({z1}, 3, 4)'), 'ok', 'Ana acknowledges revision 3');
SELECT is(pg_temp.proof('ana'), '4', 'the other sender does not have to acknowledge again to preserve the record');
SELECT is(pg_temp.proof('dora'), '-', 'without her new acknowledgment Dora still has no grant to read');

SELECT * FROM finish();
ROLLBACK;
