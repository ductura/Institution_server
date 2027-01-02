-- NF-S-TIM-DOK-SRV-2 (docs/contracts/work-team-v1.md, "Zajednički dokument"):
-- the evidence of a team's shared document. A member of the team
-- starts the team's one document explicitly (their own work becomes it); two members
-- commit into the same chain, and every segment names the member who sent it;
-- the chain keeps one principal, its holder, in every row and signed receipt;
-- concurrent members meet the chain's own answers; a member who left, the
-- holder included, opens, reads and commits nothing of it any more; the
-- teacher of the course reads the record with its authors. Personas of
-- institution.inc and evidence-acceptance.inc on Z1 of K1 (Vesna): doc-a is
-- Ana's work, Dora is in Ana's team, Boris in another team. Names and texts
-- are invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT pg_temp.id(n.who), pg_temp.id('fak_a'), n.given, n.family
  FROM (VALUES ('ana', 'Ana', 'Horvat'), ('dora', 'Dora', 'Babić'), ('boris', 'Boris', 'Anić')) AS n (who, given, family);
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
-- Everyone has acknowledged the current version 2 of Z1.
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
SELECT pg_temp.id('z1'), 2, pg_temp.id(s.who), pg_temp.id('fak_a') FROM (VALUES ('dora'), ('boris')) AS s (who);
-- Z1 was acknowledged before the mode existed, so the setter keeps its mode
-- (rule 14); the fixture sets the shared document as the table's owner.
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
CREATE FUNCTION pg_temp.open(p_actor text, p_start boolean DEFAULT false) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT outcome || coalesce('' '' || document_id, '''') FROM app.open_student_work({z1}, %L)', p_start))
$$;
-- The commit the web process makes (11 arguments, no resolution): p_actor
-- sends one segment from p_initial to p_final at p_revision.
CREATE FUNCTION pg_temp.commit(p_actor text, p_request text, p_segment text, p_seq bigint, p_revision bigint,
                               p_initial text, p_final text, p_payload text, p_predecessor text,
                               p_session text, p_column text DEFAULT 'outcome') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT (%s)::text FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
    p_column, 'pkg-a', p_request, p_revision, pg_temp.sha(p_initial), pg_temp.sha(p_final),
    pg_temp.descriptor('pkg-a', 'doc-a', p_segment, p_seq, p_seq, 1, p_payload, p_predecessor, 123, p_session)::text,
    p_payload, 'synthetic://pkg-a/' || p_request, p_final))
$$;
-- Ana's team, kept once it exists (she leaves it later).
CREATE TEMP TABLE team_a (id uuid);
CREATE FUNCTION pg_temp.record(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(revision || ' ' || family_name, ', ' ORDER BY revision), '-')
      FROM app.team_document_record({z1}, %L) $q$, (SELECT id FROM team_a)))
$$;
CREATE FUNCTION pg_temp.rows(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT concat_ws('|', (SELECT count(*) FROM evidence.document WHERE id = 'doc-a'),
                          (SELECT count(*) FROM evidence.document_revision WHERE document_id = 'doc-a'),
                          (SELECT count(*) FROM evidence.package WHERE document_id = 'doc-a'),
                          (SELECT count(*) FROM evidence.segment WHERE document_id = 'doc-a'),
                          (SELECT count(*) FROM evidence.receipt WHERE evidence_package_id = 'pkg-a')) $q$)
$$;

-- Catalogue: forced RLS, owned by the evidence role, no runtime role on the rows.
SELECT is((SELECT string_agg(format('%s|%s|%s', c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole), ',' ORDER BY c.relname)
             FROM pg_class c WHERE c.oid = ANY (ARRAY['evidence.team_document'::regclass, 'evidence.segment_author'::regclass])),
  't|t|ductus_evidence,t|t|ductus_evidence', 'the team document tables belong to the evidence role, with RLS forced');
SELECT ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_identity']) AS r
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
  CROSS JOIN unnest(ARRAY['evidence.team_document', 'evidence.segment_author']) AS t
  WHERE has_table_privilege(r, t, p)
), 'no runtime role reads or writes the team document tables directly');
SELECT is(
  (SELECT string_agg(f || ':' || has_function_privilege('ductus_app', f, 'EXECUTE'), ',' ORDER BY f COLLATE "C")
     FROM unnest(ARRAY['app.shared_document_team_of(uuid,uuid)', 'app.actor_shared_document_teams()',
                       'app.lock_team_document(uuid)', 'app.lock_team_document_shared(uuid)',
                       'app.team_document_team(uuid,uuid)',
                       'app.team_document_segment_authors(uuid,uuid)', 'app.team_document_record(uuid,uuid)']) AS f),
  'app.actor_shared_document_teams():false,app.lock_team_document(uuid):false,'
  'app.lock_team_document_shared(uuid):false,app.shared_document_team_of(uuid,uuid):false,'
  'app.team_document_record(uuid,uuid):true,app.team_document_segment_authors(uuid,uuid):false,app.team_document_team(uuid,uuid):false',
  'the web role calls only the record; the helpers stay with the owners');

-- Teams: Ana and Dora in one, Boris in another.
SELECT is(pg_temp.code('ana', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$), 'ok', 'Ana creates a team');
SELECT is(pg_temp.code('dora', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, pg_temp.team_of('ana'))), 'ok', 'Dora joins it');
SELECT is(pg_temp.code('boris', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$), 'ok', 'Boris creates his own team');
INSERT INTO team_a SELECT pg_temp.team_of('ana');

-- Before anyone opens it, the team has no document and Dora reads none of Ana's work.
SELECT is(pg_temp.rows('dora'), '0|0|0|0|0', 'Dora reads no row of Ana''s own work');
SELECT is(pg_temp.ask('vesna', format('SELECT count(*)::text FROM app.team_document_record({z1}, %L)', pg_temp.team_of('ana'))),
  '0', 'the team''s record is empty before the document is opened');

-- Start: opening alone binds nothing; the member who starts it explicitly makes
-- their own work the team's one document.
SELECT is(pg_temp.open('ana'), 'not_started', 'opening without a start leaves the team without a document');
SELECT is(pg_temp.open('ana', true), 'opened doc-a', 'Ana starts the team''s document with her work');
SELECT is((SELECT concat_ws('|', document_id, holder_id = pg_temp.id('ana'), team_id = pg_temp.team_of('ana'))
             FROM evidence.team_document), 'doc-a|t|t', 'it is now the document of Ana''s team, held by Ana');
SELECT is(pg_temp.ask('vesna', format('SELECT count(*) || ''|'' || bool_and(revision IS NULL) FROM app.team_document_record({z1}, %L)',
                                      (SELECT id FROM team_a))),
  '1|true', 'once opened, the record names the document before its first change');
SELECT is(pg_temp.open('dora'), 'opened doc-a', 'Dora opens the same document');
SELECT is(pg_temp.open('dora', true), 'opened doc-a', 'and starting it again changes nothing');
SELECT is((SELECT count(*)::integer FROM evidence.project WHERE principal_id = pg_temp.id('dora')), 0,
  'Dora has no work of her own: one chain per work');
SELECT is(pg_temp.open('boris'), 'not_started', 'Boris, in another team, does not get Ana''s document');
SELECT is(pg_temp.open('vesna'), 'not_found', 'the teacher opens no work');
SELECT is(pg_temp.rows('dora'), '1|1|1|0|0', 'Dora reads the rows of the team''s document');
SELECT is(pg_temp.rows('boris'), '0|0|0|0|0', 'Boris reads none of them');

-- Two members write into the one chain.
SELECT is(pg_temp.ask('dora', $$ SELECT outcome || ' ' || current_revision FROM app.evidence_commit_context('doc-a', 'tx-dora-1') $$),
  'ok 0', 'Dora gets the context of the team''s document');
SELECT is(pg_temp.commit('ana', 'tx-ana-1', 'seg-1', 1, 0, repeat('a', 64), 'prvi odlomak', repeat('1', 64), NULL, 'session-ana'),
  'reserved', 'Ana commits revision 1');
SELECT is(pg_temp.commit('dora', 'tx-dora-1', 'seg-2', 2, 1, 'prvi odlomak', 'prvi odlomak, drugi odlomak',
                         repeat('2', 64), repeat('1', 64), 'session-dora'),
  'reserved', 'Dora commits revision 2 on top of it');
SELECT is(pg_temp.commit('ana', 'tx-ana-2', 'seg-3', 3, 1, 'prvi odlomak', 'prvi odlomak, treći', repeat('3', 64),
                         repeat('1', 64), 'session-ana', 'outcome || '' '' || current_revision'),
  'stale_base 2', 'Ana, writing at the same time on revision 1, meets the chain''s stale base with the state');
SELECT is(pg_temp.commit('ana', 'tx-ana-2', 'seg-3', 3, 2, 'prvi odlomak, drugi odlomak', 'prvi odlomak, drugi odlomak, treći',
                         repeat('3', 64), repeat('2', 64), 'session-ana'),
  'reserved', 'and commits again on revision 2');
SELECT is(pg_temp.commit('dora', 'tx-dora-1', 'seg-2', 2, 1, 'prvi odlomak', 'prvi odlomak, drugi odlomak',
                         repeat('2', 64), repeat('1', 64), 'session-dora'),
  'duplicate_pending', 'Dora''s retry is the same acceptance');

-- One chain with one principal; the author is the member.
SELECT is((SELECT string_agg(s.id || ':' || (s.principal_id = pg_temp.id('ana')) || ':' || ((r.receipt_payload::jsonb->>'principalId')::uuid = pg_temp.id('ana')),
                             ',' ORDER BY s.sequence_from)
             FROM evidence.segment s JOIN evidence.receipt r ON r.segment_id = s.id AND r.evidence_package_id = s.evidence_package_id
            WHERE s.document_id = 'doc-a'),
  'seg-1:true:true,seg-2:true:true,seg-3:true:true', 'every segment and signed receipt keeps the chain''s one principal');
SELECT is((SELECT string_agg(a.revision || ':' || n.family_name, ',' ORDER BY a.revision)
             FROM evidence.segment_author a JOIN identity.person_name n ON n.user_id = a.author_id
            WHERE a.document_id = 'doc-a'),
  '1:Horvat,2:Babić,3:Horvat', 'every segment records the member who sent it');
SELECT is((SELECT current_revision::text || ' ' || (current_content_hash = pg_temp.sha('prvi odlomak, drugi odlomak, treći'))
             FROM evidence.document WHERE id = 'doc-a'), '3 true', 'the document is at the last revision of both members');

-- The record of the team's document: members and the teacher, nobody else.
SELECT is(pg_temp.record(a.name), '1 Horvat, 2 Babić, 3 Horvat', a.name || ' reads the record with its authors')
FROM (VALUES ('ana'), ('dora'), ('vesna')) AS a (name);
SELECT is(pg_temp.code(a.name, format('SELECT 1 FROM app.team_document_record({z1}, %L)', pg_temp.team_of('ana'))), 'ZD404',
  a.name || ' does not read the record of Ana''s team')
FROM (VALUES ('boris'), ('marko'), ('iva'), ('tomo')) AS a (name);
SELECT is(pg_temp.code('anon', format('SELECT 1 FROM app.team_document_record({z1}, %L)', pg_temp.team_of('ana'))), 'ZD401',
  'without a session nothing is read');
SELECT is(pg_temp.code('vesna', 'SELECT 1 FROM app.team_document_record({z1}, gen_random_uuid())'), 'ZD404', 'an unknown team reads 404');
SELECT is(pg_temp.ask('vesna', format('SELECT count(*)::text FROM app.team_document_record({z1}, %L)', pg_temp.team_of('boris'))),
  '0', 'a team without a document has an empty record');
SELECT is(pg_temp.ask('vesna', format($q$ SELECT bool_and(accepted_minute = date_trunc('minute', accepted_minute))::text
                                            FROM app.team_document_record({z1}, %L) $q$, pg_temp.team_of('ana'))),
  'true', 'the record carries the minute, never the second');

-- The relation: a current member is the student of the team's work.
SELECT is(pg_temp.ask(a.name, $$ SELECT concat_ws('|', institution.can('write', 'doc-a'), institution.can('read', 'doc-a')) $$),
  a.result, a.name || ' writes and reads the team''s document: ' || a.result)
FROM (VALUES ('ana', 't|t'), ('dora', 't|t'), ('boris', 'f|f'), ('vesna', 'f|t')) AS a (name, result);
SELECT is(pg_temp.code('dora', $$ SELECT 1 FROM collaboration.publish_live_state('doc-a', NULL, 'živo stanje') $$), 'ok',
  'Dora publishes the live state of the team''s document');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM collaboration.publish_live_state('doc-a', NULL, 'drugo živo stanje') $$),
  'conflict', 'Ana, without Dora''s token, meets the live channel''s conflict');
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome FROM collaboration.read_live_state('doc-a', NULL) $$),
  'empty', 'the teacher cannot read the private draft of the team''s document');
SELECT is(pg_temp.code('boris', $$ SELECT 1 FROM collaboration.read_live_state('doc-a', NULL) $$), 'ZD403',
  'Boris reads no live state of it');

-- Submission: every current member gets past the team check (here the
-- revision named is not the current one); NF-S-TIM-DOK-SRV-3 lets a member who
-- does not hold the chain submit it in the holder's name (355 covers the flow).
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 99) $$), 'stale_revision',
  'the holder, a current member, reaches the submission''s own checks');
SELECT is(pg_temp.ask('dora', $$ SELECT outcome FROM app.request_submission('doc-a', 99) $$), 'stale_revision',
  'so does a member who does not hold the chain');

-- Leaving: a former member commits, opens and reads nothing of it.
SELECT is(pg_temp.code('dora', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$), 'ok', 'Dora leaves the team');
SELECT is(pg_temp.commit('dora', 'tx-dora-2', 'seg-4', 4, 3, 'prvi odlomak, drugi odlomak, treći', 'kasni odlomak',
                         repeat('4', 64), repeat('3', 64), 'session-dora'),
  'unauthorized', 'a former member cannot send a segment');
SELECT is(pg_temp.ask('dora', $$ SELECT outcome FROM app.evidence_commit_context('doc-a', 'tx-dora-2') $$),
  'not_found', 'nor gets its context');
SELECT is(pg_temp.rows('dora'), '0|0|0|0|0', 'nor reads its rows');
SELECT is(pg_temp.ask('dora', $$ SELECT concat_ws('|', institution.can('write', 'doc-a'), institution.can('read', 'doc-a')) $$),
  'f|f', 'nor has a relation to it');
SELECT is(pg_temp.code('dora', $$ SELECT 1 FROM collaboration.read_live_state('doc-a', NULL) $$), 'ZD403', 'nor reads its live state');
SELECT is(pg_temp.code('dora', format('SELECT 1 FROM app.team_document_record({z1}, %L)', pg_temp.team_of('ana'))), 'ZD404',
  'nor its record');
SELECT is(pg_temp.record('ana'), '1 Horvat, 2 Babić, 3 Horvat', 'her segment stays hers');
SELECT is((SELECT count(*)::integer FROM evidence.segment WHERE document_id = 'doc-a'), 3, 'and nothing was written');

-- The holder leaving loses the team's document too, though it was her own work.
SELECT is(pg_temp.code('dora', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, pg_temp.team_of('ana'))), 'ok',
  'Dora joins again');
SELECT is(pg_temp.code('ana', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$), 'ok', 'Ana, the holder, leaves');
SELECT is(pg_temp.commit('ana', 'tx-ana-3', 'seg-4', 4, 3, 'prvi odlomak, drugi odlomak, treći', 'kasni odlomak',
                         repeat('4', 64), repeat('3', 64), 'session-ana'),
  'unauthorized', 'the former holder cannot send a segment');
SELECT is(pg_temp.open('ana'), 'not_found', 'nor opens it');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 3) $$), 'unauthorized',
  'nor submits the team''s document, though her principal is the chain''s');
SELECT is(pg_temp.rows('ana'), '0|0|0|0|0', 'nor reads its rows');
SELECT is(pg_temp.code('ana', $$ SELECT 1 FROM collaboration.read_live_state('doc-a', NULL) $$), 'ZD403', 'nor its live state');
SELECT is(pg_temp.ask('ana', format(
  'SELECT %I::text FROM app.commit_evidence_segment(%L, %L, %s, %L, %L, %L::jsonb, %L, %L, %L)', 'outcome', 'pkg-a', 'tx-ana-9',
  3, pg_temp.sha('prvi odlomak, drugi odlomak, treći'), pg_temp.sha('kasni odlomak'),
  pg_temp.descriptor('pkg-a', 'doc-a', 'seg-9', 4, 4, 1, repeat('9', 64), repeat('3', 64), 123, 'session-ana')::text,
  repeat('9', 64), 'synthetic://pkg-a/tx-ana-9', 'kasni odlomak')),
  'ZD403: not a current member of the team', 'nor through the older 9-argument acceptance');
SELECT is(pg_temp.commit('dora', 'tx-dora-3', 'seg-4', 4, 3, 'prvi odlomak, drugi odlomak, treći', 'Dorin nastavak',
                         repeat('4', 64), repeat('3', 64), 'session-dora'),
  'reserved', 'Dora, a member again, goes on in the same chain');
SELECT is(pg_temp.record('vesna'), '1 Horvat, 2 Babić, 3 Horvat, 4 Babić', 'the teacher reads the whole record');

-- An own work made before joining the team is closed for writing once its author is a member.
SELECT is(pg_temp.code('boris', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$), 'ok', 'Boris leaves his team');
SELECT is(left(pg_temp.open('boris', true), 6), 'opened', 'without a team he starts a work of his own');
CREATE TEMP TABLE boris_work AS
SELECT k.id AS package_id, d.id AS document_id, d.current_content_hash AS hash
  FROM evidence.package k JOIN evidence.document d ON d.id = k.document_id
 WHERE k.principal_id = pg_temp.id('boris');
GRANT SELECT ON boris_work TO PUBLIC;
SELECT is(pg_temp.code('boris', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, (SELECT id FROM team_a))), 'ok',
  'then joins Ana''s team');
SELECT is(pg_temp.ask('boris', format(
  'SELECT outcome FROM app.commit_evidence_segment(%L, %L, 0, %L, %L, %L::jsonb, %L, %L, %L, NULL::jsonb, NULL::jsonb)',
  w.package_id, 'tx-boris-1', w.hash, pg_temp.sha('Borisov tekst'),
  pg_temp.descriptor(w.package_id, w.document_id, 'seg-boris-1', 1, 1, 1, repeat('7', 64), NULL, 123, 'session-boris')::text,
  repeat('7', 64), 'synthetic://boris/tx-boris-1', 'Borisov tekst')), 'unauthorized',
  'a member sends no segment into his own earlier work: the team''s document is the one chain')
FROM boris_work w;
SELECT is(pg_temp.ask('boris', format('SELECT outcome FROM app.evidence_commit_context(%L, %L)', w.document_id, 'tx-boris-1')),
  'not_found', 'nor gets its context')
FROM boris_work w;
SELECT is(pg_temp.ask('boris', format('SELECT outcome FROM app.request_submission(%L, 0)', w.document_id)), 'unauthorized',
  'nor submits it')
FROM boris_work w;
SELECT is(pg_temp.open('boris'), 'opened doc-a', 'opening gives him the team''s document');

-- Teams off: nobody writes, the record stays.
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), false, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;
SELECT is(pg_temp.commit('dora', 'tx-dora-4', 'seg-5', 5, 4, 'Dorin nastavak', 'još', repeat('5', 64), repeat('4', 64), 'session-dora'),
  'unauthorized', 'with teams off nobody writes into the team''s document');
SELECT is(pg_temp.record('vesna'), '1 Horvat, 2 Babić, 3 Horvat, 4 Babić', 'the record stays readable for the teacher');

-- Submission: the holder submits the team's document only while a current
-- member; after leaving, she neither submits it nor reads its submission.
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;
CREATE FUNCTION pg_temp.request(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT outcome || coalesce(' ' || submission_request_id, '')
                                   FROM app.request_submission('doc-a', 4) $q$)
$$;
CREATE TEMP TABLE ana_request (id uuid);
GRANT SELECT ON ana_request TO PUBLIC;
CREATE FUNCTION pg_temp.on_request(p_actor text, p_sql text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, replace(p_sql, '{request}', quote_literal((SELECT id FROM ana_request)) || '::uuid'))
$$;
SELECT is(pg_temp.code('ana', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, (SELECT id FROM team_a))), 'ok',
  'with teams on again, Ana rejoins her team');
SELECT is(pg_temp.ask('dora', $$ SELECT outcome FROM app.request_submission('doc-a', 99) $$), 'stale_revision',
  'a member who is not the holder reaches the submission''s own checks (step 3; 355 covers the flow)');
INSERT INTO ana_request SELECT split_part(r, ' ', 2)::uuid FROM (SELECT pg_temp.request('ana') AS r) x
 WHERE split_part(r, ' ', 1) = 'requested';
SELECT is((SELECT count(*)::integer FROM ana_request), 1, 'Ana, the holder and a member, asks to submit revision 4');
SELECT isnt(pg_temp.on_request('ana', 'SELECT outcome FROM app.read_submission_record({request})'), 'not_found',
  'and reads the record of her request');
SELECT is(pg_temp.code('ana', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$), 'ok',
  'before the submission is recorded, she leaves the team');
SELECT is(pg_temp.on_request('ana', format('SELECT outcome FROM app.record_submission({request}, %L)',
                                           pg_temp.sha('Dorin nastavak'))),
  'unauthorized', 'the former holder cannot record the submission of the team''s document');
SELECT is((SELECT count(*)::integer FROM evidence.submission WHERE assignment_id = pg_temp.id('z1')), 0, 'nothing was submitted');
SELECT is(pg_temp.on_request('ana', 'SELECT outcome FROM app.read_submission_record({request})'), 'not_found',
  'nor reads the record of her request, with the segments of the others');
SELECT is(pg_temp.request('ana'), 'unauthorized', 'nor asks to submit it again');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.withdraw_submission({z1}, 'kljuc', '1') $$), 'not_found',
  'nor withdraws anything of it');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.my_submission_reconstruction({z1}) $$), 'not_found',
  'nor reads a reconstruction of its submission');
SELECT is(pg_temp.ask('ana', $$ SELECT state FROM app.my_submission_state({z1}) $$), 'not_found',
  'nor its submission state');
SELECT is(pg_temp.code('ana', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$, (SELECT id FROM team_a))), 'ok',
  'Ana joins again');
SELECT is(pg_temp.on_request('ana', format('SELECT outcome FROM app.record_submission({request}, %L)',
                                           pg_temp.sha('Dorin nastavak'))),
  'recorded', 'and, a member again, records the same request');
SELECT is(pg_temp.ask('vesna', $$ SELECT outcome || ' ' || body FROM collaboration.read_live_state('doc-a', NULL) $$),
  'submitted Dorin nastavak', 'the teacher reads the submitted checkpoint of the team''s document');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.my_submission_reconstruction({z1}) $$), 'found',
  'she reads its reconstruction');
CREATE TEMP TABLE ana_submission AS SELECT id FROM evidence.submission WHERE principal_id = pg_temp.id('ana');
GRANT SELECT ON ana_submission TO PUBLIC;
SELECT isnt(pg_temp.ask('ana', format('SELECT outcome FROM app.read_submission_receipt(%L)', (SELECT id FROM ana_submission))),
  'not_found', 'and its receipt');
-- With teams off, no one is a current member of the team any more.
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), false, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.read_submission_receipt(%L)', (SELECT id FROM ana_submission))),
  'not_found', 'with teams off, the holder reads no receipt of the team''s submission');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.my_submission_reconstruction({z1}) $$), 'not_found',
  'nor its reconstruction');
SELECT is(pg_temp.on_request('ana', 'SELECT outcome FROM app.read_submission_record({request})'), 'not_found',
  'nor its record');
SELECT is(
  (SELECT string_agg(f || ':' || has_function_privilege('ductus_app', f, 'EXECUTE'), ',' ORDER BY f)
     FROM unnest(ARRAY['app.team_document_left(uuid,uuid)']) AS f),
  'app.team_document_left(uuid,uuid):false', 'the web role does not call the submission helper');

-- The rows are only added. The owner cannot change or remove them either.
SELECT is(pg_temp.ask_as('ductus_evidence', 'anon', $$ UPDATE evidence.team_document SET created_at = now() RETURNING 1 $$),
  'ZD403: append-only row', 'a team document is never changed');
SELECT is(pg_temp.ask_as('ductus_evidence', 'anon', $$ DELETE FROM evidence.segment_author RETURNING 1 $$),
  'ZD403: append-only row', 'an author is never removed');
SELECT is(pg_temp.ask_as('ductus_evidence', 'anon', $$ UPDATE evidence.segment_author SET author_id = author_id RETURNING 1 $$),
  'ZD403: append-only row', 'an author is never rewritten');
SELECT is(pg_temp.ask_as('ductus_evidence', 'anon', $$ TRUNCATE evidence.segment_author $$), 'ZD403: append-only row', 'no truncate');

SELECT * FROM finish();
ROLLBACK;
