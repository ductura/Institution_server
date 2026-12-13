-- NF-S-TIM-DOK-SRV-2 (docs/contracts/work-team-v1.md, "Zajednički dokument"),
-- the two threads of train #1599 on 20261223370000:
--   1. app.teacher_teams reads the state of a member's part through the team's
--      shared document: a member who writes only into it is not "not_started",
--      and once the holder submits it every current member's part is
--      submitted (so the leave rule holds them too);
--   2. assistant.create_ai_transfer records a transfer into the team's document
--      for the member who sends it, from that member's own conversation, so the
--      member's v4 segment can link it (the acceptance holds the record to the
--      segment's author).
-- Personas of institution.inc and evidence-acceptance.inc on Z1 of K1 (Vesna):
-- doc-a is Ana's work, Dora joins Ana's team, Boris has no team. Names and
-- texts are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT pg_temp.id(n.who), pg_temp.id('fak_a'), n.given, n.family
  FROM (VALUES ('ana', 'Ana', 'Horvat'), ('dora', 'Dora', 'Babić'), ('boris', 'Boris', 'Anić')) AS n (who, given, family);
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 2, pg_temp.id(s.who), pg_temp.id('fak_a') FROM (VALUES ('dora'), ('boris')) AS s (who);
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;

CREATE FUNCTION pg_temp.code(p_actor text, p_sql text) RETURNS text
LANGUAGE sql AS $$
  SELECT CASE WHEN r ~ '^[0-9A-Z]{5}: ' THEN substr(r, 1, 5) ELSE 'ok' END FROM (SELECT pg_temp.ask(p_actor, p_sql) AS r) x
$$;
CREATE FUNCTION pg_temp.team_of(p_student text) RETURNS uuid LANGUAGE sql AS $$
  SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id(p_student)
$$;
-- The states the teacher reads, by family name.
CREATE FUNCTION pg_temp.states() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask('vesna', $q$
    SELECT string_agg(family_name || ':' || work_state, ', ' ORDER BY family_name)
      FROM app.teacher_teams({z1}) WHERE family_name IN ('Horvat', 'Babić', 'Anić') $q$)
$$;
CREATE FUNCTION pg_temp.u(p_name text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('00000000-0000-4000-8000-' || substr(md5('tim-dok-' || p_name), 1, 12))::uuid
$$;
CREATE FUNCTION pg_temp.transfer(p_actor text, p_response text, p_text text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format('SELECT transfer_id::text FROM assistant.create_ai_transfer(%L, %L, %L)',
                                     'doc-a', pg_temp.u(p_response), p_text))
$$;
CREATE FUNCTION pg_temp.link(p_name text) RETURNS jsonb LANGUAGE sql VOLATILE AS $$
  SELECT jsonb_build_object('aiTransferId', r.val, 'aiTransferSha256', t.record_sha256)
    FROM ref r JOIN assistant.ai_transfer t ON t.transfer_id::text = r.val WHERE r.name = p_name
$$;
-- The 10-argument acceptance with a v4 descriptor and its links.
CREATE FUNCTION pg_temp.commit4(p_actor text, p_request text, p_segment text, p_revision bigint, p_initial text,
                                p_final text, p_payload text, p_predecessor text, p_links jsonb) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, %L::jsonb)',
    'pkg-a', p_request, p_revision, pg_temp.sha(p_initial), pg_temp.sha(p_final),
    jsonb_set(pg_temp.descriptor('pkg-a', 'doc-a', p_segment, p_revision + 1, p_revision + 1, 1, p_payload,
                                 p_predecessor, 123, 'session-' || p_actor),
              '{evidenceSchema}', '"ductus-evidence-segment-v4"')::text,
    p_payload, 'synthetic://pkg-a/' || p_request, p_final, p_links::text))
$$;

-- A conversation of Ana and one of Dora on Z1, each with one response.
SET LOCAL ROLE ductus_identity;
INSERT INTO assistant.conversation (id, institution_id, student_id, assignment_id)
SELECT pg_temp.u('conv_' || w), pg_temp.id('fak_a'), pg_temp.id(w), pg_temp.id('z1') FROM (VALUES ('ana'), ('dora')) AS s (w);
INSERT INTO assistant.request (id, institution_id, student_id, assignment_id, assignment_version, conversation_id,
  idempotency_key, request_sha256, purpose_catalog_version, purpose_key, provider_id, model_id, config_version, state)
SELECT pg_temp.u('req_' || w), pg_temp.id('fak_a'), pg_temp.id(w), pg_temp.id('z1'), 2, pg_temp.u('conv_' || w),
       pg_temp.u('key_' || w), pg_temp.sha('req_' || w), 1, 'proofreading', 'provider-test-a', 'model-test-1', 'test-1',
       'reserved'
  FROM (VALUES ('ana'), ('dora')) AS s (w);
INSERT INTO assistant.message (id, conversation_id, institution_id, seq, request_id, role, content, content_sha256)
SELECT pg_temp.u('par_' || w), pg_temp.u('conv_' || w), pg_temp.id('fak_a'), 1, pg_temp.u('req_' || w),
       'student_paragraph', 'Izmišljeni odlomak.', pg_temp.sha('Izmišljeni odlomak.')
  FROM (VALUES ('ana'), ('dora')) AS s (w);
UPDATE assistant.request SET state = 'sent', sent_at = now() WHERE id IN (pg_temp.u('req_ana'), pg_temp.u('req_dora'));
UPDATE assistant.request SET state = 'completed', finished_at = now() WHERE id IN (pg_temp.u('req_ana'), pg_temp.u('req_dora'));
INSERT INTO assistant.message (id, conversation_id, institution_id, seq, request_id, role, content, content_sha256)
SELECT pg_temp.u('resp_' || w), pg_temp.u('conv_' || w), pg_temp.id('fak_a'), 2, pg_temp.u('req_' || w),
       'provider_response', t, pg_temp.sha(t)
  FROM (VALUES ('ana', 'Izmišljeni odgovor Ani o vijeću.'), ('dora', 'Izmišljeni odgovor Dori o gradu.')) AS s (w, t);
RESET ROLE;

-- Teams: Ana and Dora in one; Boris has none.
SELECT is(pg_temp.code('ana', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$), 'ok', 'Ana creates a team');
SELECT is(pg_temp.code('dora', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, pg_temp.team_of('ana'))), 'ok',
  'Dora joins it');
SELECT is(pg_temp.states(), 'Anić:not_started, Babić:not_started, Horvat:in_progress',
  'before the team''s document is opened only Ana, with her own work, is in progress');

-- 1. The state of a member's part is the team's document.
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.open_student_work({z1}, false) $$), 'opened', 'Ana opens her work');
SELECT is(pg_temp.states(), 'Anić:not_started, Babić:in_progress, Horvat:in_progress',
  'once it is the team''s document, Dora''s part is in progress too, without a work of her own');
SELECT is((SELECT count(*)::integer FROM evidence.project WHERE principal_id = pg_temp.id('dora')), 0,
  'Dora still has no work of her own');

-- 2. Dora's AI transfer into the team's document is hers.
INSERT INTO ref SELECT 'xfer_dora', pg_temp.transfer('dora', 'resp_dora', 'o gradu');
SELECT is((SELECT concat_ws('|', t.student_id = pg_temp.id('dora'), t.document_id, t.conversation_id = pg_temp.u('conv_dora'))
             FROM assistant.ai_transfer t JOIN ref r ON r.val = t.transfer_id::text WHERE r.name = 'xfer_dora'),
  't|doc-a|t', 'Dora records a transfer from her own response: the record names Dora, not the holder');
SELECT is(pg_temp.code('dora', format('SELECT 1 FROM assistant.create_ai_transfer(%L, %L, %L)', 'doc-a',
                                      pg_temp.u('resp_ana'), 'o vijeću')),
  'ZD403', 'Dora cannot take a passage from Ana''s conversation');
INSERT INTO ref SELECT 'xfer_ana', pg_temp.transfer('ana', 'resp_ana', 'o vijeću');
SELECT is((SELECT (t.student_id = pg_temp.id('ana'))::text
             FROM assistant.ai_transfer t JOIN ref r ON r.val = t.transfer_id::text WHERE r.name = 'xfer_ana'),
  'true', 'the holder''s own transfer still names her');
SELECT is(pg_temp.code('ana', format('SELECT 1 FROM assistant.create_ai_transfer(%L, %L, %L)', 'doc-a',
                                     pg_temp.u('resp_dora'), 'o gradu')),
  'ZD403', 'nor can Ana take one from Dora''s');
SELECT is(pg_temp.code('boris', format('SELECT 1 FROM assistant.create_ai_transfer(%L, %L, %L)', 'doc-a',
                                       pg_temp.u('resp_dora'), 'o gradu')),
  'ZD403', 'Boris, not a member, records nothing into the team''s document');
SELECT is(pg_temp.code('vesna', format('SELECT 1 FROM assistant.create_ai_transfer(%L, %L, %L)', 'doc-a',
                                       pg_temp.u('resp_dora'), 'o gradu')),
  'ZD403', 'nor does the teacher');

SELECT is(pg_temp.commit4('dora', 'tx-dora-ai-0', 'seg-ai-0', 0, repeat('a', 64), 'tekst o vijeću', repeat('5', 64),
                          NULL, jsonb_build_array(pg_temp.link('xfer_ana'))),
  'invalid', 'Dora''s segment cannot link Ana''s transfer: the record must be the author''s');
SELECT is(pg_temp.commit4('dora', 'tx-dora-ai-1', 'seg-ai-1', 0, repeat('a', 64), 'tekst o gradu', repeat('6', 64),
                          NULL, jsonb_build_array(pg_temp.link('xfer_dora'))),
  'reserved', 'Dora''s segment links her own transfer');
SELECT is((SELECT concat_ws('|', l.segment_id, l.principal_id = pg_temp.id('ana'), a.author_id = pg_temp.id('dora'))
             FROM evidence.segment_ai_transfer l
             JOIN evidence.segment_author a ON a.segment_id = l.segment_id AND a.evidence_package_id = l.evidence_package_id
             JOIN ref r ON r.val = l.ai_transfer_id::text WHERE r.name = 'xfer_dora'),
  'seg-ai-1|t|t', 'the link is in the chain of the holder, in the segment Dora sent');
SELECT is(pg_temp.commit4('ana', 'tx-ana-ai-1', 'seg-ai-2', 1, 'tekst o gradu', 'tekst o gradu i vijeću', repeat('7', 64),
                          repeat('6', 64), jsonb_build_array(pg_temp.link('xfer_ana'))),
  'reserved', 'and Ana''s next segment links hers');

-- A former member records no transfer into it.
SELECT is(pg_temp.code('dora', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$), 'ok', 'Dora leaves the team');
SELECT is(pg_temp.code('dora', format('SELECT 1 FROM assistant.create_ai_transfer(%L, %L, %L)', 'doc-a',
                                      pg_temp.u('resp_dora'), 'Izmišljeni')),
  'ZD403', 'a former member records no transfer into the team''s document');
SELECT is(pg_temp.states(), 'Anić:not_started, Babić:not_started, Horvat:in_progress',
  'and her part is no longer the team''s document');
SELECT is(pg_temp.code('dora', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, pg_temp.team_of('ana'))), 'ok',
  'Dora joins again');

-- The holder submits the team's document: every current member's part is submitted.
CREATE TEMP TABLE ana_request (id uuid);
INSERT INTO ana_request SELECT split_part(r, ' ', 2)::uuid
  FROM (SELECT pg_temp.ask('ana', $q$ SELECT outcome || coalesce(' ' || submission_request_id, '')
                                       FROM app.request_submission('doc-a', 2) $q$) AS r) x
 WHERE split_part(r, ' ', 1) = 'requested';
SELECT is((SELECT count(*)::integer FROM ana_request), 1, 'Ana asks to submit revision 2');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', (SELECT id FROM ana_request),
                                    pg_temp.sha('tekst o gradu i vijeću'))),
  'recorded', 'and the submission is recorded');
SELECT is(pg_temp.states(), 'Anić:not_started, Babić:submitted, Horvat:submitted',
  'the teacher reads Dora''s part as submitted with the team''s document');
SELECT is(pg_temp.code('dora', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$), 'ZD409',
  'so Dora no longer leaves the team, as for a submitted own part');
SELECT is(pg_temp.code('vesna', format($$ SELECT 1 FROM app.teacher_team_member({z1}, %L, %L, 'remove') $$, pg_temp.team_of('ana'), pg_temp.id('dora'))), 'ZD409',
  'nor does the teacher remove her');
SELECT is(pg_temp.code('boris', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$), 'ok',
  'Boris, without a part, still creates a team');

SELECT is(
  (SELECT string_agg(f || ':' || has_function_privilege('ductus_app', f, 'EXECUTE'), ',' ORDER BY f)
     FROM unnest(ARRAY['app.work_team_part_states(uuid,uuid[])', 'assistant.create_ai_transfer(text,uuid,text)']) AS f),
  'app.work_team_part_states(uuid,uuid[]):false,assistant.create_ai_transfer(text,uuid,text):true',
  'the grants stay: the web role creates transfers, the state reader stays internal');

SELECT * FROM finish();
ROLLBACK;
