-- NF-N-OBAV-SRV (Ductus#2064): a notification for the teacher and the mentor of a work when the
-- student submits it (submission_received), sends a revision for review (revision_sent) or asks a
-- teacher to be their mentor (mentorship_requested). One per event and recipient, written with
-- the act itself, never for the student or a teacher of another work, never failing the act
-- (C-42); listed only to the recipient while the relation holds (C-23). Personas of
-- institution.inc and mentorship.inc (Vesna teaches K1, Ana and Dora study in it, Marko teaches
-- K2 and mentors Ana's master thesis zm1, Iva administers fak-a, Tomo is of fak-b); every person,
-- work and text is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS ALL DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS ALL IMMEDIATE;
SELECT no_plan();

-- Ana's submission of Z1: the request and the recorded submission, as 086.
CREATE TEMP TABLE zv AS
SELECT a.id, a.institution_id, a.current_version, v.due_at
  FROM institution.assignment a
  JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
 WHERE a.id = pg_temp.id('z1');
GRANT SELECT ON zv TO PUBLIC;
SET CONSTRAINTS ALL DEFERRED;
SET LOCAL ROLE ductus_evidence;
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
INSERT INTO evidence.submission_request (
  id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
  revision, content_hash, requested_at
)
SELECT '00000000-0000-4000-8000-0000000003e1', a.institution_id, a.id, a.current_version, 'project-a', 'doc-a',
       pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 minute'
  FROM zv a;
INSERT INTO evidence.submission (
  id, submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
  artifact_hash, requested_at, due_at, recorded_at
)
SELECT '00000000-0000-4000-8000-0000000003f1', q.id, q.institution_id, q.principal_id, q.assignment_id,
       q.assignment_version, q.revision, q.content_hash, q.requested_at, (SELECT due_at FROM zv), now()
  FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-0000000003e1';
SET CONSTRAINTS ALL IMMEDIATE;
RESET ROLE;
INSERT INTO ref VALUES ('sub_a', '00000000-0000-4000-8000-0000000003f1');

-- 1. Catalogue.
SELECT is((SELECT string_agg(concat_ws(' ', p.oid::regprocedure, pg_get_userbyid(p.proowner), p.prosecdef::text,
                                       'search_path=""' = ANY (p.proconfig)), '; ' ORDER BY p.oid::regprocedure::text)
             FROM pg_proc p
            WHERE p.oid IN ('institution.list_work_event_notifications(uuid)'::regprocedure,
                            'institution.notify_revision_sent()'::regprocedure,
                            'institution.notify_mentorship_requested()'::regprocedure,
                            'app.submission_work_of(uuid)'::regprocedure,
                            'app.notify_submission_owner(uuid,uuid,uuid)'::regprocedure)),
  'app.notify_submission_owner(uuid,uuid,uuid) ductus_identity true t; '
  || 'app.submission_work_of(uuid) ductus_evidence true t; '
  || 'institution.list_work_event_notifications(uuid) ductus_identity true t; '
  || 'institution.notify_mentorship_requested() ductus_identity true t; '
  || 'institution.notify_revision_sent() ductus_identity true t',
  'owners, SECURITY DEFINER and an empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f
       FROM unnest(ARRAY['ductus_app', 'ductus_identity', 'ductus_worker', 'ductus_retention', 'ductus_evidence',
                         'ductus_auth', 'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['institution.list_work_event_notifications(uuid)',
                              'institution.notify_revision_sent()',
                              'institution.notify_mentorship_requested()',
                              'app.submission_work_of(uuid)',
                              'app.notify_submission_owner(uuid,uuid,uuid)']) f
      WHERE has_function_privilege(r, f, 'EXECUTE')
        AND r <> pg_get_userbyid((SELECT p.proowner FROM pg_proc p WHERE p.oid = f::regprocedure)) $$,
  ARRAY['ductus_app institution.list_work_event_notifications(uuid)',
        'ductus_identity app.submission_work_of(uuid)',
        'ductus_evidence app.notify_submission_owner(uuid,uuid,uuid)'],
  'who executes what, besides the owners');
SELECT is((SELECT count(*)::int FROM pg_trigger
            WHERE tgname IN ('revision_send_notify', 'mentorship_request_notify', 'submission_receipt_notify')
              AND tgenabled = 'O'), 3, 'the triggers exist and are enabled');
SELECT is((institution.notification_kind_order())[12:14], ARRAY['submission_received', 'revision_sent', 'mentorship_requested'],
  'the new kinds are at the end of the fixed order');

CREATE FUNCTION pg_temp.inbox(p_actor text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.ask(p_actor, $$ SELECT coalesce(string_agg(n.kind || ':' || coalesce(p.name, '?'), ',' ORDER BY n.kind, p.name), '')
                                   FROM institution.list_work_event_notifications(NULL) n
                                   LEFT JOIN pg_temp.who p ON p.id = n.student_id $$)
$f$;
CREATE TEMP TABLE who AS SELECT name, id FROM person;
GRANT SELECT ON who TO PUBLIC;
CREATE FUNCTION pg_temp.notices(p_kind text) RETURNS int LANGUAGE sql AS $f$
  SELECT count(*)::int FROM institution.notification WHERE kind = p_kind
$f$;
CREATE FUNCTION pg_temp.notify_submission(p_submission text, p_student text, p_assignment text) RETURNS text
LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL ROLE ductus_evidence;
  PERFORM app.notify_submission_owner(p_submission::uuid, pg_temp.id(p_student), pg_temp.id(p_assignment));
  RESET ROLE;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RESET ROLE;
  RETURN SQLSTATE || ': ' || SQLERRM;
END
$f$;

CREATE FUNCTION pg_temp.send_revision(p_student text, p_assignment text, p_document text) RETURNS text
LANGUAGE plpgsql AS $f$
BEGIN
  SET LOCAL ROLE ductus_identity;
  INSERT INTO collaboration.revision_send (institution_id, assignment_id, owner_id, document_id, round, answered_seq)
  VALUES (pg_temp.id('fak_a'), pg_temp.id(p_assignment), pg_temp.id(p_student), p_document, 1, 1);
  RESET ROLE;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  RESET ROLE;
  RETURN SQLSTATE || ': ' || SQLERRM;
END
$f$;

-- 2. A submission tells every teacher of the work, from the evidence path; the student keeps her
-- own 'submission_recorded'.
SELECT is(pg_temp.notify_submission('00000000-0000-4000-8000-0000000003f1', 'ana', 'z1'), 'ok', 'the evidence role notifies');
SELECT is(pg_temp.notices('submission_received'), 1, 'one notification for the one teacher of Z1');
SELECT is((SELECT concat_ws(' ', recipient_id = pg_temp.id('vesna'), read_at IS NULL,
                            event_key = 'submission_received:00000000-0000-4000-8000-0000000003f1',
                            target_id = pg_temp.id('z1'))
             FROM institution.notification WHERE kind = 'submission_received'),
  't t t t', 'for Vesna, unread, keyed by the submission, aimed at the assignment');
SELECT is(pg_temp.notices('submission_recorded'), 1, 'the student is told as before');
SELECT is(pg_temp.inbox('vesna'), 'submission_received:ana', 'the teacher sees it, with the student of the work');
SELECT is(pg_temp.inbox('ana'), '', 'the student does not get it');
SELECT is(pg_temp.inbox('dora'), '', 'another student of the course does not');
SELECT is(pg_temp.inbox('marko'), '', 'a teacher of another course does not');
SELECT is(pg_temp.inbox('iva'), '', 'the administrator does not');
SELECT is(pg_temp.inbox('tomo'), '', 'a person of another institution does not');
SELECT is(pg_temp.notify_submission('00000000-0000-4000-8000-0000000003f1', 'ana', 'z1'), 'ok', 'the same event again');
SELECT is(pg_temp.notices('submission_received'), 1, 'a repeated event writes no second notification');
SELECT is(pg_temp.notify_submission('00000000-0000-4000-8000-0000000003f2', 'dora', 'z3'), 'ok',
  'a student who is no student of the assignment');
SELECT is(pg_temp.notices('submission_received'), 1, 'tells nobody');

-- C-42: a notification that cannot be written never fails the submission.
ALTER TABLE institution.notification ADD CONSTRAINT test_refuse_work_events
  CHECK (kind NOT IN ('submission_received', 'revision_sent', 'mentorship_requested')) NOT VALID;
SELECT is(pg_temp.notify_submission('00000000-0000-4000-8000-0000000003f3', 'dora', 'z1'), 'ok',
  'C-42: the submission path goes on when the teachers'' notice fails');
SELECT is((SELECT count(*)::int FROM institution.notification
            WHERE event_key = 'submission_recorded:00000000-0000-4000-8000-0000000003f3'), 1,
  'and the student''s own notice is still written');
SELECT is((SELECT count(*)::int FROM institution.notification
            WHERE event_key = 'submission_received:00000000-0000-4000-8000-0000000003f3'), 0,
  'the failed teachers'' notice left nothing');
SELECT is(pg_temp.send_revision('dora', 'z1', 'doc-d'), 'ok', 'C-42: a revision is sent when its notice fails');
SELECT is(pg_temp.ask('dora', format('SELECT institution.request_mentorship(%L, %L)', pg_temp.id('marko'), 'specialist_thesis'))
            ~ '^[0-9a-f-]{36}$', true, 'C-42: a mentorship is requested when its notice fails');
SELECT is(pg_temp.notices('revision_sent') + pg_temp.notices('mentorship_requested'), 0, 'and neither notice was written');
ALTER TABLE institution.notification DROP CONSTRAINT test_refuse_work_events;

-- 3. A revision sent for review tells every teacher of the work.
SELECT is(pg_temp.send_revision('ana', 'z1', 'doc-a'), 'ok', 'Ana sends a revision of Z1');
SELECT is(pg_temp.send_revision('ana', 'zm1', 'doc-m'), 'ok', 'and of her mentorship work');
SELECT is(pg_temp.notices('revision_sent'), 2, 'one per send and teacher');
SELECT is(pg_temp.inbox('vesna'), 'revision_sent:ana,submission_received:ana', 'the teacher of the course is told of Z1');
SELECT is(pg_temp.inbox('marko'), 'revision_sent:ana', 'the mentor is told of the mentorship work, and only of it');
SELECT is(pg_temp.inbox('ana'), '', 'the student is not told of her own send');
SELECT is(pg_temp.inbox('dora'), '', 'another student is not');

-- 4. A mentorship request tells the teacher asked, nobody else.
INSERT INTO ref SELECT 'rq', pg_temp.ask('dora', format('SELECT institution.request_mentorship(%L, %L)', pg_temp.id('marko'), 'master_thesis'));
SELECT is(pg_temp.notices('mentorship_requested'), 1, 'one notification for the request');
SELECT is((SELECT concat_ws(' ', recipient_id = pg_temp.id('marko'), target_id = pg_temp.id('rq'),
                            event_key = 'mentorship_requested:' || pg_temp.id('rq'))
             FROM institution.notification WHERE kind = 'mentorship_requested'),
  't t t', 'for Marko, aimed at and keyed by the request');
SELECT is(pg_temp.inbox('marko'), 'mentorship_requested:dora,revision_sent:ana', 'the teacher asked sees it');
SELECT is(pg_temp.inbox('vesna'), 'revision_sent:ana,submission_received:ana', 'another teacher does not');
SELECT is(pg_temp.inbox('dora'), '', 'the student who asked does not');
SELECT is(pg_temp.ask('boris', format('SELECT institution.request_mentorship(%L, %L)', pg_temp.id('nina'), 'bachelor_thesis')),
  'ZD403: forbidden', 'a request to a teacher whose role nobody confirmed is refused');
SELECT is(pg_temp.notices('mentorship_requested'), 1, 'and tells nobody');

-- 5. The new kinds keep an archive, a snooze and a muted set like every other kind.
SELECT is(pg_temp.ask('vesna', format('SELECT institution.archive_notification(%L)::text',
    (SELECT id FROM institution.notification WHERE kind = 'submission_received'))), '', 'the recipient archives one');
SELECT is((SELECT archived_at IS NOT NULL FROM institution.notification WHERE kind = 'submission_received'), true, 'archived');
SELECT is(pg_temp.ask('marko', format('SELECT institution.snooze_notification(%L, now() + interval ''1 day'')::text',
    (SELECT id FROM institution.notification WHERE kind = 'mentorship_requested'))), '', 'the recipient snoozes one');
SELECT is(pg_temp.ask('dora', format('SELECT institution.archive_notification(%L)::text',
    (SELECT id FROM institution.notification WHERE kind = 'mentorship_requested'))), 'ZD403: forbidden',
  'nobody else can');
SELECT is(pg_temp.ask('vesna', $$ SELECT institution.set_muted_notification_kinds('{mentorship_requested,submission_received,revision_sent}')::text $$),
  '{submission_received,revision_sent,mentorship_requested}', 'the new kinds can be muted, kept in the fixed order');

-- 6. The list answers only the caller's own rows, and only while the relation holds.
SELECT matches(pg_temp.ask('dora', format('SELECT count(*)::text FROM institution.list_work_event_notifications(%L)',
    (SELECT id FROM institution.notification WHERE kind = 'submission_received'))), '^ZD403',
  'another person cannot use a notification as a cursor');
SELECT matches(pg_temp.ask('vesna', format('SELECT count(*)::text FROM institution.list_work_event_notifications(%L)',
    (SELECT id FROM institution.notification WHERE kind = 'submission_recorded' LIMIT 1))), '^ZD403',
  'nor a notification of another kind');
SELECT is(pg_temp.ask('vesna', format('SELECT count(*)::text FROM institution.list_work_event_notifications(%L)',
    (SELECT id FROM institution.notification WHERE kind = 'submission_received'))),
  (SELECT count(*)::text FROM institution.notification n, institution.notification c
    WHERE c.kind = 'submission_received' AND n.recipient_id = c.recipient_id
      AND n.kind IN ('submission_received', 'revision_sent', 'mentorship_requested')
      AND (n.created_at, n.id) < (c.created_at, c.id)),
  'a cursor of her own pages on, to the rows after it');
SELECT matches(pg_temp.ask('anon', $$ SELECT count(*)::text FROM institution.list_work_event_notifications(NULL) $$), '^ZD401',
  'without a session it is refused');
SELECT is(pg_temp.ask('dora', format('SELECT institution.withdraw_mentorship_request(%L)::text', pg_temp.id('rq'))), 'true',
  'Dora withdraws her request');
SELECT is(pg_temp.inbox('marko'), 'revision_sent:ana', 'a withdrawn request is no longer listed');
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna');
SELECT is(pg_temp.inbox('vesna'), '', 'a teacher who left the course sees none of its notices');

SELECT * FROM finish();
ROLLBACK;
