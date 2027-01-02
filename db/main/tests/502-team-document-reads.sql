-- IP-13a (docs/contracts/work-team-v1.md, "Zajednički dokument"): the reads of
-- the writing record that a team's shared document gives every current member.
-- A member reads what its holder reads; a former member and a person outside
-- the team read nothing. 348 covers the live state and the commit, 355 the
-- submission, 440 the correspondence. Personas of institution.inc and
-- evidence-acceptance.inc on Z1 of K1: Ana holds doc-a, Dora is in the same team,
-- Boris in another one, Iva in none. Names and texts are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
ALTER TABLE institution.assignment ALTER COLUMN notice_template_version SET DEFAULT 4;
\ir fixtures/evidence-acceptance.inc
-- Start Z1 without the generic fixture's synthetic legacy rows. Only these
-- two team tests seed new acknowledgments through the real template-4 RPC.
DELETE FROM institution.notice_acknowledgment
 WHERE assignment_id = pg_temp.id('z1') AND notice_binding = 'legacy_unverified';
\ir fixtures/suggestion-receipt-signing.inc
SELECT no_plan();

INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
SELECT is(pg_temp.ask(w, 'SELECT ''ok'' FROM institution.acknowledge_notice({z1}, 2, 4)'), 'ok',
          w || ' acknowledges the shared notice') FROM unnest(ARRAY['ana','dora','boris']) AS a(w);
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
                               p_payload text, p_predecessor text, p_resolution jsonb DEFAULT NULL,
                               p_not_received boolean DEFAULT false) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, %L::jsonb, %L::boolean)',
    'pkg-a', p_request, p_seq - 1, pg_temp.sha(p_initial), pg_temp.sha(p_final),
    pg_temp.descriptor('pkg-a', 'doc-a', p_segment, p_seq, p_seq, 1, p_payload, p_predecessor, 123, 'session-' || p_actor)::text,
    p_payload, 'synthetic://pkg-a/' || p_request, p_final, p_resolution::text, p_not_received))
$$;

-- The shared reads, each asked for all its rows as one text.
CREATE TEMP TABLE read_path (label text PRIMARY KEY, call text NOT NULL);
INSERT INTO read_path (label, call) VALUES
  ('read_process_summary_source', $$app.read_process_summary_source('doc-a')$$),
  ('read_replay_source', $$app.read_replay_source('doc-a')$$),
  ('read_replay_checkpoints', $$app.read_replay_checkpoints('doc-a', (SELECT array_agg(pg_temp.sha(b)) FROM unnest(ARRAY['prvi','prvi drugi','prvi treći','prvi']) b))$$),
  ('read_replay_resolutions', $$app.read_replay_resolutions('doc-a')$$),
  ('read_replay_restores', $$app.read_replay_restores('doc-a')$$),
  ('read_replay_paragraph_restores', $$app.read_replay_paragraph_restores('doc-a')$$),
  ('read_replay_steps_not_received', $$app.read_replay_steps_not_received('doc-a')$$),
  ('read_replay_moments', $$app.read_replay_moments('doc-a')$$),
  ('read_replay_comment_states', $$app.read_replay_comment_states('doc-a')$$),
  ('read_process_summary_restores', $$app.read_process_summary_restores('doc-a')$$),
  ('read_process_summary_steps_not_received', $$app.read_process_summary_steps_not_received('doc-a', 'process_summary')$$),
  ('read_replay_sessions_with_arrivals', $$app.read_replay_sessions_with_arrivals('doc-a')$$),
  ('read_replay_sessions', $$app.read_replay_sessions('doc-a')$$),
  ('read_replay_authors', $$app.read_replay_authors('doc-a')$$),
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
SELECT is(pg_temp.commit('ana', 'r-3', 'seg-3', 3, 'prvi drugi', 'prvi treći', repeat('3', 64), repeat('2', 64), NULL, true), 'reserved', 'Ana writes revision 3');
SELECT is(pg_temp.commit('ana', 'r-4', 'seg-4', 4, 'prvi treći', 'prvi', repeat('4', 64), repeat('3', 64)), 'reserved', 'Ana goes back to the text of revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.record_revision_restore('doc-a', 1) $$), 'recorded', 'and it is recorded as a restore');
-- The texts here are no documents, so the record of a restored paragraph is a fixture row (589 records through the RPC).
INSERT INTO evidence.paragraph_restore (document_id, institution_id, revision, block_id, restored_from_revision, principal_id)
VALUES ('doc-a', pg_temp.id('fak_a'), 4, '0f1e2d3c-4b5a-4968-8776-655443322110', 1, pg_temp.id('ana'));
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

-- What only the owner of a work is answered, asked under the roles that ask it:
-- the text kept for a reconstruction, progress and pace.
CREATE FUNCTION pg_temp.add_kept(p_document text, p_owner text, p_revision bigint, p_body text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO evidence.reconstruction_checkpoint (evidence_package_id, institution_id, document_id, principal_id, revision, segment_hash, body)
  VALUES (replace(p_document, 'doc', 'pkg'), pg_temp.id('fak_a'), p_document, pg_temp.id(p_owner), p_revision, repeat('2', 64), p_body)
$$;
SELECT pg_temp.add_kept('doc-a', 'ana', 2, 'prvi drugi');
CREATE FUNCTION pg_temp.own_text(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce(string_agg(body, '',''), ''-'') FROM app.read_own_reconstruction_checkpoint(%L, 9)', p_document))
$$;
CREATE FUNCTION pg_temp.own_progress(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, 'SELECT coalesce(string_agg(concat_ws('':'', coalesce(p.document_id, ''-''), p.current_revision, p.content_hash, p.last_edited_at), '',''), ''no assignment'')
    FROM institution.student_assignment_progress() p WHERE p.assignment_id = {z1}')
$$;
CREATE FUNCTION pg_temp.own_heads(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_identity', p_actor, 'SELECT coalesce(string_agg(document_id || '':'' || current_revision, '',''), ''-'')
    FROM app.student_own_work_heads() WHERE assignment_id = {z1}')
$$;
CREATE FUNCTION pg_temp.own_pace(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask_as('ductus_identity', p_actor, 'SELECT coalesce(string_agg(document_id || '':'' || revision, '',''), ''-'')
    FROM app.student_own_work_pace_points({z1}, current_date - 7, current_date + 1)')
$$;
CREATE FUNCTION pg_temp.own(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' | ', pg_temp.own_text(p_actor, p_document), pg_temp.own_heads(p_actor), pg_temp.own_pace(p_actor))
$$;
CREATE FUNCTION pg_temp.messages(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, 'SELECT coalesce(string_agg(body, '' ''), ''-'') FROM collaboration.list_work_messages(''doc-a'')')
$$;
SELECT ok(pg_temp.ask(who, format('SELECT message_id::text FROM collaboration.create_work_message(''doc-a'', %L)', who)) ~ '^[0-9a-f-]{36}$', who || ' writes a message')
  FROM unnest(ARRAY['ana', 'vesna']) WITH ORDINALITY AS w (who, n) ORDER BY n;

-- The texts the server checks Lekta changes against, and the feedback on the work.
CREATE FUNCTION pg_temp.lekta(p_actor text, p_document text DEFAULT 'doc-a') RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT coalesce(string_agg(revision || '':'' || body, '', '' ORDER BY revision DESC), ''-'')
    FROM app.work_lekta_revision_texts(%L, 3)', p_document))
$$;
CREATE FUNCTION pg_temp.feedback(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, 'SELECT concat_ws('' '', p.has_feedback, p.feedback_unread) FROM institution.student_assignment_progress() p WHERE p.assignment_id = {z1}')
$$;
SELECT matches(pg_temp.ask('vesna', $$ SELECT collaboration.create_comment_draft('doc-a', 'Izmišljeni komentar.',
  '{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "quote": "a", "prefix": "", "suffix": "", "startHint": 0, "endHint": 1}')::text $$), '^[0-9a-f-]{36}$', 'the teacher drafts a comment');
SELECT is(pg_temp.feedback('ana') || ', ' || pg_temp.feedback('dora'), 'f f, f f', 'a draft is no feedback');
SELECT is(pg_temp.ask('vesna', $$ SELECT count(*)::text FROM collaboration.publish_comments('doc-a') $$), '1', 'and publishes it');
SELECT is(coalesce(pg_temp.ask('vesna', format('SELECT collaboration.resolve_thread(%L::uuid)::text', (SELECT thread_id FROM collaboration.comment))), ''), '', 'and resolves its thread');

-- An individual work of one revision, with its text kept: doc-<key>, the name
-- of its writer when no key is given.
CREATE FUNCTION pg_temp.individual(p_who text, p_text text, p_key text DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_pkg text := 'pkg-' || coalesce(p_key, p_who); v_doc text := 'doc-' || coalesce(p_key, p_who);
  v_project text := 'project-' || coalesce(p_key, p_who);
  v_user uuid := pg_temp.id(p_who); v_fak uuid := pg_temp.id('fak_a'); v_z1 uuid := pg_temp.id('z1'); v_out text;
BEGIN
  SET CONSTRAINTS ALL DEFERRED;
  SET LOCAL ROLE ductus_evidence;
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES (v_project, v_fak, v_z1, v_user);
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  VALUES (v_doc, v_fak, v_project, v_user, repeat('a', 64));
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
  VALUES (v_doc, v_fak, 0, v_user, repeat('a', 64));
  INSERT INTO evidence.package (id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id, max_payload_bytes)
  VALUES (v_pkg, v_fak, '00000000-0000-4000-8000-0000000000d1', v_doc, v_project, v_user, 'standard-v1', 2097152);
  RESET ROLE;
  v_out := pg_temp.ask(p_who, format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, 0, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
    v_pkg, 'r-' || p_who, repeat('a', 64), pg_temp.sha(p_text),
    pg_temp.descriptor(v_pkg, v_doc, 'seg-' || p_who, 1, 1, 1, repeat('6', 64), NULL, 123, 'session-' || p_who)::text,
    repeat('6', 64), 'synthetic://' || v_pkg || '/r', p_text));
  SET CONSTRAINTS ALL IMMEDIATE;
  PERFORM pg_temp.add_kept(v_doc, p_who, 1, p_text);
  RETURN v_out;
END
$$;

-- What the holder reads now; each read has something to give.
CREATE FUNCTION pg_temp.nothing(p_answer text) RETURNS boolean LANGUAGE sql AS $$
  SELECT p_answer = '-' OR p_answer ~ '^(ZD40[34]:|\(not_found,)'
$$;
CREATE TEMP TABLE holder_reads AS SELECT label, pg_temp.read('ana', label) AS answer FROM read_path;
SELECT ok(NOT pg_temp.nothing(answer) AND answer !~ '^[0-9A-Z]{5}: ', format('the holder reads %s', label)) FROM holder_reads ORDER BY label;
SELECT is(pg_temp.read('dora', label), answer, format('a member reads the same: %s', label)) FROM holder_reads ORDER BY label;
SELECT ok(pg_temp.nothing(pg_temp.read(who, label)), format('%s, outside the team, reads nothing: %s', who, label))
  FROM read_path, unnest(ARRAY['boris', 'iva']) AS who ORDER BY who, label;
SELECT is(pg_temp.own('ana'), 'prvi drugi | doc-a:4 | doc-a:4', 'the holder has the text, progress and pace');
SELECT matches(pg_temp.own_progress('ana'), '^doc-a:4:', 'and the state of the assignment');
SELECT is(pg_temp.own('dora'), pg_temp.own('ana'), 'a member has the same text, progress and pace');
SELECT is(pg_temp.own_progress('dora'), pg_temp.own_progress('ana'), 'and the same state of the assignment');
SELECT is(pg_temp.own(who), '- | - | -', format('%s, outside the team, has none of it', who)) FROM unnest(ARRAY['boris', 'iva']) AS who;
SELECT is(pg_temp.lekta(who), '3:prvi treći, 2:prvi drugi', format('%s has the texts of two revisions', who)) FROM unnest(ARRAY['ana', 'dora']) AS who;
SELECT matches(pg_temp.lekta(who), '^ZD403:', format('%s has no text of a revision', who)) FROM unnest(ARRAY['boris', 'iva', 'vesna']) AS who;
SELECT is(pg_temp.feedback('ana') || ', ' || pg_temp.feedback('dora') || ', ' || pg_temp.feedback('boris'), 't t, t t, f f',
  'the holder and a member have the feedback, another team does not');
SELECT is(pg_temp.ask('dora', format($$ SELECT item_kind FROM collaboration.mark_work_items_seen('doc-a', ARRAY['comment'], ARRAY[%L]::uuid[]) $$,
  (SELECT id FROM collaboration.comment))), 'comment', 'Dora opens the comment');
SELECT is(pg_temp.feedback('ana') || ', ' || pg_temp.feedback('dora'), 't t, t f', 'which stays unread for the holder');
SELECT matches(pg_temp.ask('vesna', $$ SELECT request_id::text FROM collaboration.create_revision_request('doc-a',
  '{"nodeId": "1f0e2d3c-4b5a-4968-8776-655443322110", "quote": "a", "prefix": "", "suffix": "", "startHint": 0, "endHint": 1}',
  'Izmišljena uputa.', 4) $$), '^[0-9a-f-]{36}$', 'the teacher asks for a revision');
SELECT is(pg_temp.feedback('ana') || ', ' || pg_temp.feedback('dora') || ', ' || pg_temp.feedback('boris'), 't t, t t, f f',
  'which is new feedback for a member too, not for another team');
-- What a member writes is as it was: a restore is recorded by whoever writes in
-- the document now, the origin of a revision by the holder.
SELECT is(pg_temp.ask(who, $$ SELECT outcome FROM app.record_revision_restore('doc-a', 2) $$), answer, format('%s: a restore', who))
  FROM (VALUES ('ana', 'no_matching_revision'), ('dora', 'no_matching_revision'), ('boris', 'not_found'), ('iva', 'not_found')) AS w (who, answer);
SELECT matches(pg_temp.ask('dora', $$ SELECT recorded::text FROM app.work_origin_segments_record_lekta('doc-a', 3,
  '[{"blockId": "1f0e2d3c-4b5a-4968-8776-655443322110", "start": 0, "end": 4, "kind": "typed"}]', NULL, NULL, '[]') AS r (recorded) $$),
  '^ZD403:', 'and no origin of a revision');

SELECT is(pg_temp.team('dora', 'leave'), 'ok', 'Dora leaves the team');
SELECT ok(pg_temp.nothing(pg_temp.read('dora', label)), format('a former member reads nothing: %s', label)) FROM read_path ORDER BY label;
SELECT is(pg_temp.own('dora') || ' ' || pg_temp.own_progress('dora'), '- | - | - -', 'nor has the text, progress or pace');
SELECT matches(pg_temp.lekta('dora'), '^ZD403:', 'nor the text of a revision');
SELECT is(pg_temp.feedback('dora'), 'f f', 'nor the feedback on it');
SELECT is(pg_temp.ask('dora', $$ SELECT outcome FROM app.record_revision_restore('doc-a', 2) $$), 'not_found', 'nor a restore');
SELECT is(pg_temp.ask('dora', $$ SELECT outcome FROM app.record_paragraph_restore('doc-a', 1, 4, '0f1e2d3c-4b5a-4968-8776-655443322110') $$),
  'not_found', 'nor a restored paragraph');
SELECT is(pg_temp.read('ana', label), answer, format('and the holder still reads %s', label)) FROM holder_reads ORDER BY label;

SELECT is(pg_temp.team('dora', 'join', pg_temp.team_of('ana')), 'ok', 'Dora joins again');
SELECT is(pg_temp.team('ana', 'leave'), 'ok', 'Ana leaves the team');
SELECT ok(pg_temp.nothing(pg_temp.read('ana', label)), format('a former holder reads nothing: %s', label)) FROM read_path ORDER BY label;
SELECT is(pg_temp.read('dora', label), answer, format('and the member still reads %s', label)) FROM holder_reads ORDER BY label;
SELECT is(pg_temp.own('ana'), '- | - | -', 'a former holder has no text, progress or pace');
SELECT is(pg_temp.own_progress('ana'), '-', 'the assignment stays, without a work');
SELECT matches(pg_temp.lekta('ana'), '^ZD403:', 'and no text of a revision');
SELECT is(pg_temp.own('dora'), 'prvi drugi | doc-a:4 | doc-a:4', 'the member still has it all');
SELECT is(pg_temp.messages('ana'), 'ana vesna', 'a former holder keeps their own earlier correspondence (440)');

SELECT is(pg_temp.commit('dora', 'r-5', 'seg-5', 5, 'prvi', 'prvi peti', repeat('5', 64), repeat('4', 64)), 'reserved', 'the team writes on');
SELECT pg_temp.add_kept('doc-a', 'ana', 5, 'prvi peti');
SELECT is(pg_temp.own('ana') || ' ' || pg_temp.own_progress('ana'), '- | - | - -', 'and a former holder has none of it');
SELECT is(pg_temp.own('dora'), 'prvi peti | doc-a:5 | doc-a:5', 'the member who writes on has it');
SELECT is(pg_temp.team('ana', 'join', pg_temp.team_of('boris')), 'ok', 'Ana joins another team');
SELECT is(pg_temp.own('ana') || ' ' || pg_temp.own_progress('ana'), '- | - | - -', 'a member of another team has none of it');
SELECT is(pg_temp.team('ana', 'leave'), 'ok', 'Ana leaves that team');
SELECT is(pg_temp.team('ana', 'join', pg_temp.team_of('dora')), 'ok', 'and comes back');
SELECT is(pg_temp.own('ana'), 'prvi peti | doc-a:5 | doc-a:5', 'a holder who came back has it all again');

SAVEPOINT present;
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM app.set_assignment_team_setting({z1}, false, 2, 3, 'student_choice', 'shared_document') $$), 'ok', 'the teacher turns teams off');
SELECT is(pg_temp.own('ana'), '- | doc-a:5 | doc-a:5', 'with teams off a holder in the team keeps progress and pace, not the text');
SELECT is(pg_temp.own('dora') || ' ' || pg_temp.own_progress('dora'), '- | - | - -', 'and a member has none of it');
SELECT matches(pg_temp.lekta('dora'), '^ZD403:', 'nor the text of a revision');
ROLLBACK TO present;
SELECT is(pg_temp.ask('ana', $$ SELECT app.my_team_work_state({z1}) $$), 'in_progress', 'a holder in the team and the course has the state of its work');
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('ana');
SELECT is(pg_temp.own('ana') || ' ' || pg_temp.own_progress('ana'), '- | - | - no assignment', 'a holder who left the course has no text, progress, pace or assignment');
SELECT is(pg_temp.ask('ana', $$ SELECT app.my_team_work_state({z1}) $$), 'not_started', 'nor the state of the team''s work');
SELECT is(pg_temp.commit('dora', 'r-6', 'seg-6', 6, 'prvi peti', 'prvi sesti', repeat('6', 64), repeat('5', 64)), 'reserved', 'the team writes on without them');
SELECT pg_temp.add_kept('doc-a', 'ana', 6, 'prvi sesti');
SELECT is(pg_temp.own('dora'), 'prvi sesti | doc-a:6 | doc-a:6', 'the member who writes on has it');
SELECT is(pg_temp.own('ana'), '- | - | -', 'and a holder who left the course has none of it');
SAVEPOINT unenrolled;
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
  SELECT course_id, institution_id, user_id, role FROM institution.course_member
  WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('ana');
SELECT is(pg_temp.own('ana'), 'prvi sesti | doc-a:6 | doc-a:6', 'a holder enrolled again, still in the team, has it all as it is now');
SELECT is(pg_temp.ask('ana', $$ SELECT app.my_team_work_state({z1}) $$), 'in_progress', 'and the state of the team''s work');
ROLLBACK TO unenrolled;
SELECT is(pg_temp.ask('vesna', $$ SELECT 'ok' FROM app.set_assignment_team_setting({z1}, false, 2, 3, 'student_choice', 'shared_document') $$), 'ok', 'the teacher turns teams off');
SELECT is(pg_temp.own('ana'), '- | - | -', 'nor with teams off');
ROLLBACK TO present;
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('dora');
SELECT is(pg_temp.own('dora') || ' ' || pg_temp.own_progress('dora'), '- | - | - no assignment', 'nor has a member who left the course');
ROLLBACK TO present;

-- A member's older work of their own is never given in place of the shared one,
-- nor to the others in the team. Its id sorts before the shared one, so the
-- order of the ids alone would give it.
SELECT is(pg_temp.team('dora', 'leave'), 'ok', 'Dora leaves');
SELECT is(pg_temp.individual('dora', 'dorin', '0'), 'reserved', 'and writes a work of their own');
SELECT is(pg_temp.own('dora', 'doc-0'), 'dorin | doc-0:1 | doc-0:1', 'which is read as an individual work');
SELECT is(pg_temp.team('dora', 'join', pg_temp.team_of('ana')), 'ok', 'Dora is back in the team');
SELECT is(pg_temp.own('dora'), 'prvi peti | doc-a:5 | doc-a:5', 'and has the shared document only');
SELECT is(pg_temp.own('ana', 'doc-0'), '- | doc-a:5 | doc-a:5', 'the holder has nothing of the work of a member');
SELECT matches(pg_temp.lekta('ana', 'doc-0'), '^ZD403:', 'nor the text of its revisions');

-- A work that is not a team's is its owner's, also after the owner left the course.
SELECT is(pg_temp.team('boris', 'leave'), 'ok', 'Boris leaves the other team');
SELECT is(pg_temp.individual('boris', 'vlastiti'), 'reserved', 'Boris writes an individual work');
SELECT is(pg_temp.own('boris', 'doc-boris'), 'vlastiti | doc-boris:1 | doc-boris:1', 'the owner of an individual work has it all');
UPDATE institution.course_member SET member_to = now() WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('boris');
SELECT is(pg_temp.own('boris', 'doc-boris'), 'vlastiti | doc-boris:1 | doc-boris:1', 'also after leaving the course');

-- A shared document follows the same submission boundary as an individual
-- one. A member can keep writing while a request for the previous revision waits.
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.read_process_summary_source('doc-a') $$),
  'not_found', 'the teacher cannot read the team summary before P1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 5) $$),
  'requested', 'the holder requests P1 for revision 5');
-- The individual-work fixture set all constraints to immediate.
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
SELECT is(pg_temp.commit('dora', 'r-6', 'seg-6', 6, 'prvi peti', 'prvi sesti', repeat('6', 64), repeat('5', 64)),
  'reserved', 'the member writes revision 6 while the submission request is waiting');
SET CONSTRAINTS evidence.evidence_document_current_revision_fkey IMMEDIATE;
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM app.read_process_summary_source('doc-a') $$),
  'not_found', 'the request alone does not open the team summary');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_requested_submission(%L::uuid)',
  (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = 5))),
  'recorded', 'the holder records P1 through the submission RPC');
SELECT is(pg_temp.ask('vesna', $$ SELECT concat_ws('|', outcome, cardinality(segment_hashes), segment_hashes[5])
  FROM app.read_process_summary_source('doc-a') $$), 'found|5|' || repeat('5', 64),
  'the teacher reads the team summary through P1 and no part of revision 6');

SELECT * FROM finish();
ROLLBACK;
