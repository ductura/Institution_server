-- ARH-D2 (D-299), 20261226485000: the trash and the deletion request are for a
-- work of the caller alone. A team's document reads as one that does not exist
-- for every member and for the administrator, rows from before the rule
-- included; a draft that is submitted or becomes a team's document leaves the
-- trash. Every person, document and hash below is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.v(p_actor text, p_sql text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, p_sql)
$$;
CREATE FUNCTION pg_temp.trail() RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT ARRAY(SELECT kind || ':' || count(*) FROM evidence.work_deletion_event
                WHERE document_id = 'doc-a' AND actor_id = pg_temp.id('ana') GROUP BY kind ORDER BY kind)
$$;

-- Shape: the function is the owner's, runs as the inserting role and is on
-- exactly the two tables whose row ends a draft of one person.
SELECT is(
  (SELECT pg_get_userbyid(p.proowner) || ':' || p.prosecdef || ':' || array_to_string(p.proconfig, ',')
     FROM pg_proc p WHERE p.oid = 'evidence.close_draft_trash()'::regprocedure),
  'ductus_evidence:false:search_path=""', 'the trigger function is no definer and has an empty search_path');
SELECT is(
  ARRAY(SELECT t.tgrelid::regclass::text FROM pg_trigger t
         WHERE t.tgfoid = 'evidence.close_draft_trash()'::regprocedure AND t.tgenabled = 'O' ORDER BY 1),
  ARRAY['evidence.submission_request', 'evidence.team_document'], 'a submission and a team link close the trash row');
SELECT is(
  ARRAY(SELECT n FROM unnest(ARRAY['app', 'evidence']) AS n WHERE has_schema_privilege('ductus_evidence', n, 'CREATE')),
  '{}'::text[], 'the right to create, given for the migration, is taken back');

-- A trashed draft that is then submitted.
SAVEPOINT submitted;
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.trash_draft('doc-a') $$), 'trashed', 'Ana trashes her draft');
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0,
                       repeat('a', 64), repeat('d', 64), repeat('b', 64)), 'reserved', 'she writes on');
SELECT is(pg_temp.v('ana', $$ SELECT count(*) FROM app.trashed_drafts() $$), '1', 'which does not restore it');
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested', 'she submits it');
SELECT is(pg_temp.v('ana', $$ SELECT count(*) FROM app.trashed_drafts() $$), '0', 'a submitted work is not in the trash');
SELECT is((SELECT count(*) FROM evidence.draft_trash WHERE document_id = 'doc-a' AND restored_at IS NULL), 0::bigint,
  'and is not marked for deletion');
SELECT is(pg_temp.trail(), ARRAY['draft_restored:1', 'draft_trashed:1'], 'the trail names Ana, once per step');
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.restore_draft('doc-a') $$), 'not_trashed', 'nothing is left to restore');
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.trash_draft('doc-a') $$), 'submitted', 'and it is not trashed again');
ROLLBACK TO submitted;

-- A draft that is not in the trash leaves no trail when it is submitted.
SAVEPOINT plain;
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0,
                       repeat('a', 64), repeat('d', 64), repeat('b', 64)), 'reserved', 'Ana writes');
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested', 'and submits');
SELECT is(pg_temp.trail(), '{}'::text[], 'no trail of a restore that did not happen');
ROLLBACK TO plain;

-- Z1 of K1 with teams on a shared document, as in 348-team-document-evidence.
INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
VALUES (pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a'));
SET LOCAL ROLE ductus_identity;
INSERT INTO institution.assignment_team_setting
  (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
RESET ROLE;
SELECT is(pg_temp.v('ana', $$ SELECT outcome FROM app.trash_draft('doc-a') $$), 'trashed', 'Ana trashes her own draft');
SELECT is(pg_temp.v('ana', $$ SELECT 1 FROM app.team_action({z1}, 'create', NULL) $$), '1', 'Ana makes a team');
SELECT is(pg_temp.v('dora', format($$ SELECT 1 FROM app.team_action({z1}, 'join', %L) $$,
  (SELECT team_id FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id('ana')))),
  '1', 'Dora joins it');
SELECT is(pg_temp.v('ana', $$ SELECT outcome || ' ' || document_id FROM app.open_student_work({z1}, false) $$),
  'opened doc-a', 'Ana opens her work');
SELECT is((SELECT count(*) FROM evidence.team_document WHERE document_id = 'doc-a'), 1::bigint, 'which is the team''s now');
SELECT is((SELECT count(*) FROM evidence.draft_trash WHERE document_id = 'doc-a' AND restored_at IS NULL), 0::bigint,
  'a team''s document leaves the trash');
SELECT is(pg_temp.trail(), ARRAY['draft_restored:1', 'draft_trashed:1'], 'with one trail');

-- Every member meets the answer of a document that does not exist.
CREATE FUNCTION pg_temp.answers(p_document text) RETURNS text[] LANGUAGE sql AS $$
  SELECT ARRAY(SELECT DISTINCT pg_temp.ask(a.who, format(q.sql, p_document))
                 FROM unnest(ARRAY['ana', 'dora']) AS a (who),
                      unnest(ARRAY['SELECT outcome FROM app.trash_draft(%L)', 'SELECT outcome FROM app.restore_draft(%L)',
                                   'SELECT outcome FROM app.request_work_deletion(%L, ''Razlog'')']) AS q (sql))
$$;
SELECT is(pg_temp.answers('doc-x'), ARRAY['not_found'], 'a missing document');
SELECT is(pg_temp.answers('doc-a'), pg_temp.answers('doc-x'), 'a team''s draft answers the same to every member');

-- The member who opened it first leaves the team, and the others submit.
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0,
                       repeat('a', 64), repeat('d', 64), repeat('b', 64)), 'reserved', 'Ana writes in it');
SELECT is(pg_temp.v('ana', $$ SELECT 1 FROM app.team_action({z1}, 'leave', NULL) $$), '1', 'and leaves the team');
SELECT is((SELECT count(*) FROM institution.work_team_members_now(pg_temp.id('z1')) WHERE student_id = pg_temp.id('ana')),
  0::bigint, 'Ana is no longer in the team');
SELECT is((SELECT principal_id FROM evidence.document WHERE id = 'doc-a'), pg_temp.id('ana'),
  'yet the document still names her');
SELECT is(pg_temp.answers('doc-a'), ARRAY['not_found'], 'the draft answers the same to her and to the team');
SELECT is(pg_temp.v('dora', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested', 'Dora submits');
SELECT is(pg_temp.v('dora', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
    (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d'))), 'recorded', 'and it is recorded');
SELECT is(pg_temp.answers('doc-a'), ARRAY['not_found'], 'the team''s submission answers the same too');

-- Rows from before this rule: a pending request and a trash row over the
-- team's document are shown to nobody and decided by nobody.
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.draft_trash (institution_id, document_id, principal_id, purge_after)
VALUES (pg_temp.id('fak_a'), 'doc-a', pg_temp.id('ana'), now() + interval '30 days');
INSERT INTO evidence.work_deletion_request (id, institution_id, document_id, requester_id, reason)
VALUES ('00000000-0000-4000-8000-000000004281', pg_temp.id('fak_a'), 'doc-a', pg_temp.id('ana'), 'Izmišljen razlog');
RESET ROLE;
SELECT is(pg_temp.v('ana', $$ SELECT count(*) FROM app.trashed_drafts() $$), '0', 'an old trash row is not listed');
SELECT is(pg_temp.v('ana', $$ SELECT count(*) FROM app.my_work_deletion_requests() $$), '0', 'nor an old pending request');
SELECT is(pg_temp.v('iva', $$ SELECT count(*) FROM app.pending_work_deletions() $$), '0', 'nor to the administrator');
SELECT is(pg_temp.v('iva', $$ SELECT outcome FROM app.approve_work_deletion('00000000-0000-4000-8000-000000004281') $$),
  pg_temp.v('iva', $$ SELECT outcome FROM app.approve_work_deletion('00000000-0000-4000-8000-00000000dead') $$),
  'an approval meets the answer of a missing request');
SELECT is(pg_temp.v('iva', $$ SELECT outcome FROM app.approve_work_deletion('00000000-0000-4000-8000-000000004281') $$),
  'not_found', 'which is not_found');
SELECT is(pg_temp.v('iva', $$ SELECT outcome FROM app.reject_work_deletion('00000000-0000-4000-8000-000000004281') $$),
  'not_found', 'a rejection too');
SELECT is((SELECT state FROM evidence.work_deletion_request WHERE document_id = 'doc-a'), 'pending', 'nothing was decided');
SELECT is(pg_temp.trail(), ARRAY['draft_restored:1', 'draft_trashed:1'], 'and nothing more is on the trail');

-- One decided before the rule stays in the requester's history.
SET LOCAL ROLE ductus_evidence;
UPDATE evidence.work_deletion_request SET state = 'approved', decided_by = pg_temp.id('iva'), decided_at = now()
 WHERE document_id = 'doc-a';
RESET ROLE;
SELECT is(pg_temp.v('ana', $$ SELECT state FROM app.my_work_deletion_requests() $$), 'approved', 'a decided one stays visible');

SELECT * FROM finish();
ROLLBACK;
