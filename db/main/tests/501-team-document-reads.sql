-- IP-13a (docs/contracts/work-team-v1.md, "Zajednički dokument"): the reads of
-- the writing record that a team's shared document gives every current member.
-- A member reads what its holder reads; a former member and a person outside
-- the team read nothing. 348 covers the live state and the commit, 355 the
-- submission. Personas of institution.inc and evidence-acceptance.inc on Z1 of
-- K1: Ana holds doc-a, Dora is in her team, Boris in another one, Iva in none.
-- Names and texts are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
\ir fixtures/suggestion-receipt-signing.inc
SELECT no_plan();

INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 2, pg_temp.id(s.who), pg_temp.id('fak_a') FROM (VALUES ('dora'), ('boris')) AS s (who);
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;

CREATE FUNCTION pg_temp.team_of(p_student text) RETURNS uuid LANGUAGE sql AS $$
  SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id(p_student)
$$;
CREATE FUNCTION pg_temp.team(p_actor text, p_action text, p_team uuid DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT ''ok'' FROM app.team_action({z1}, %L, %L)', p_action, p_team))
$$;
CREATE FUNCTION pg_temp.commit(p_actor text, p_request text, p_segment text, p_seq bigint, p_initial text, p_final text,
                               p_payload text, p_predecessor text, p_resolution jsonb DEFAULT NULL) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, %L::jsonb)',
    'pkg-a', p_request, p_seq - 1, pg_temp.sha(p_initial), pg_temp.sha(p_final),
    pg_temp.descriptor('pkg-a', 'doc-a', p_segment, p_seq, p_seq, 1, p_payload, p_predecessor, 123, 'session-' || p_actor)::text,
    p_payload, 'synthetic://pkg-a/' || p_request, p_final, p_resolution::text))
$$;

-- The shared reads, each asked for all its rows as one text.
CREATE TEMP TABLE read_path (label text PRIMARY KEY, call text NOT NULL);
INSERT INTO read_path (label, call) VALUES
  ('read_process_summary_source', $$app.read_process_summary_source('doc-a')$$),
  ('read_replay_source', $$app.read_replay_source('doc-a')$$),
  ('read_replay_checkpoints', $$app.read_replay_checkpoints('doc-a', (SELECT array_agg(pg_temp.sha(b)) FROM unnest(ARRAY['prvi','prvi drugi','prvi treći','prvi']) b))$$),
  ('read_replay_resolutions', $$app.read_replay_resolutions('doc-a')$$),
  ('read_replay_restores', $$app.read_replay_restores('doc-a')$$),
  ('read_replay_sessions', $$app.read_replay_sessions('doc-a')$$),
  ('read_replay_suggestions', $$app.read_replay_suggestions('doc-a')$$),
  ('read_work_versions', $$app.read_work_versions('doc-a', NULL)$$),
  ('read_shown_versions', $$app.read_shown_versions('doc-a', false, pg_temp.sha('prvi'))$$),
  ('read_work_export', $$app.read_work_export('doc-a', NULL)$$),
  ('read_work_export 2', $$app.read_work_export('doc-a', 2)$$),
  ('read_live_state', $$collaboration.read_live_state('doc-a', NULL)$$),
  ('read_submission_word_source', $$app.read_submission_word_source('doc-a', 4)$$);
CREATE FUNCTION pg_temp.read(p_actor text, p_label text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, 'SELECT coalesce(string_agg(r::text, '' '' ORDER BY r::text), ''-'') FROM ' || call || ' AS r')
    FROM read_path WHERE label = p_label
$$;

SELECT is(pg_temp.team('ana', 'create'), 'ok', 'Ana creates a team');
SELECT is(pg_temp.team('dora', 'join', pg_temp.team_of('ana')), 'ok', 'Dora joins it');
SELECT is(pg_temp.team('boris', 'create'), 'ok', 'Boris has a team of his own');
SELECT is(pg_temp.ask('ana', 'SELECT outcome FROM app.open_student_work({z1}, true)'), 'opened', 'Ana starts the shared document');
SELECT is(pg_temp.commit('ana', 'r-1', 'seg-1', 1, repeat('a', 64), 'prvi', repeat('1', 64), NULL), 'reserved', 'Ana writes revision 1');
SELECT is(pg_temp.commit('dora', 'r-2', 'seg-2', 2, 'prvi', 'prvi drugi', repeat('2', 64), repeat('1', 64),
  '{"kind": "keep_local", "conflictBaseRevision": 0}'), 'reserved', 'Dora writes revision 2 over a conflict');
SELECT is(pg_temp.commit('ana', 'r-3', 'seg-3', 3, 'prvi drugi', 'prvi treći', repeat('3', 64), repeat('2', 64)), 'reserved', 'Ana writes revision 3');
SELECT is(pg_temp.commit('ana', 'r-4', 'seg-4', 4, 'prvi treći', 'prvi', repeat('4', 64), repeat('3', 64)), 'reserved', 'Ana goes back to the text of revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.record_revision_restore('doc-a', 1) $$), 'recorded', 'and it is recorded as a restore');
SELECT is(pg_temp.ask('ana', $$ SELECT 'ok' FROM collaboration.publish_live_state('doc-a', NULL, 'prvi') $$), 'ok', 'live');
INSERT INTO collaboration.suggestion
  (id, institution_id, assignment_id, owner_id, author_id, document_id, anchor, text, base_hash, state, decided_at)
VALUES ('00000000-0000-4000-8000-000000000001', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'), 'doc-a',
  '{"nodeId": "0f1e2d3c-4b5a-4968-8776-655443322110", "quote": "drugi", "prefix": "prvi ", "suffix": "", "startHint": 5, "endHint": 10}',
  'treći', pg_temp.sha('prvi drugi'), 'accepted', now());
INSERT INTO collaboration.suggestion_application
  (suggestion_id, institution_id, document_id, base_hash, result_hash, node_id, range_start, range_end, revision, bound_at)
VALUES ('00000000-0000-4000-8000-000000000001', pg_temp.id('fak_a'), 'doc-a', pg_temp.sha('prvi drugi'), pg_temp.sha('prvi treći'),
  '0f1e2d3c-4b5a-4968-8776-655443322110', 5, 10, 3, now());

SELECT is(pg_temp.sign_suggestion_receipt('ana', 'r-3'), 'signed', 'the receipt of the accepted suggestion is signed');

-- What the holder reads now; each read has something to give.
CREATE FUNCTION pg_temp.nothing(p_answer text) RETURNS boolean LANGUAGE sql AS $$
  SELECT p_answer = '-' OR p_answer ~ '^(ZD40[34]:|\(not_found,)'
$$;
CREATE TEMP TABLE holder_reads AS SELECT label, pg_temp.read('ana', label) AS answer FROM read_path;
SELECT ok(NOT pg_temp.nothing(answer) AND answer !~ '^[0-9A-Z]{5}: ', format('the holder reads %s', label)) FROM holder_reads ORDER BY label;
SELECT is(pg_temp.read('dora', label), answer, format('a member reads the same: %s', label)) FROM holder_reads ORDER BY label;
SELECT ok(pg_temp.nothing(pg_temp.read(who, label)), format('%s, outside the team, reads nothing: %s', who, label))
  FROM read_path, unnest(ARRAY['boris', 'iva']) AS who ORDER BY who, label;

SELECT is(pg_temp.team('dora', 'leave'), 'ok', 'Dora leaves the team');
SELECT ok(pg_temp.nothing(pg_temp.read('dora', label)), format('a former member reads nothing: %s', label)) FROM read_path ORDER BY label;
SELECT is(pg_temp.read('ana', label), answer, format('and the holder still reads %s', label)) FROM holder_reads ORDER BY label;

SELECT is(pg_temp.team('dora', 'join', pg_temp.team_of('ana')), 'ok', 'Dora joins again');
SELECT is(pg_temp.team('ana', 'leave'), 'ok', 'Ana leaves the team');
SELECT ok(pg_temp.nothing(pg_temp.read('ana', label)), format('a former holder reads nothing: %s', label)) FROM read_path ORDER BY label;
SELECT is(pg_temp.read('dora', label), answer, format('and the member still reads %s', label)) FROM holder_reads ORDER BY label;

SELECT * FROM finish();
ROLLBACK;
