-- SRV-DS-OBAVIJESTI: a notification for every active student of a course when a questionnaire
-- of it opens. Written with the state change, in the same transaction; one per questionnaire
-- and student, so a second open can never tell twice; never for the author, a teacher, a member
-- who has left, or a student of another course. Personas of institution.inc: Vesna teaches K1,
-- Ana and Dora study in it, Marko teaches K2, Boris is in no course, Tomo studies in K3 of
-- another institution. Every person and text is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.inbox(p_actor text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.ask(p_actor, $$ SELECT coalesce(string_agg(kind || ':' || course_id, ',' ORDER BY target_id), '')
                                   FROM institution.list_questionnaire_notifications(NULL) $$)
$f$;
CREATE FUNCTION pg_temp.notices() RETURNS int LANGUAGE sql AS $f$
  SELECT count(*)::int FROM institution.notification WHERE kind = 'questionnaire_opened'
$f$;
CREATE FUNCTION pg_temp.notified(p_user text) RETURNS int LANGUAGE sql AS $f$
  SELECT count(*)::int FROM institution.notification
   WHERE kind = 'questionnaire_opened' AND recipient_id = pg_temp.id(p_user)
$f$;

-- 1. Catalogue: the trigger function belongs to the owner role and is not callable by the app;
-- only the list is, and the new kind is part of the store's check.
SELECT is((SELECT concat_ws(' ', pg_get_userbyid(p.proowner), p.prosecdef::text, 'search_path=""' = ANY (p.proconfig))
             FROM pg_proc p WHERE p.oid = 'institution.list_questionnaire_notifications(uuid)'::regprocedure),
  'ductus_identity true t', 'the list: identity owner, SECURITY DEFINER, empty search_path');
SELECT bag_eq(
  $$ SELECT r || ' ' || f
       FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_evidence',
                         'ductus_auth', 'ductus_test_stranger', 'public']) r
      CROSS JOIN unnest(ARRAY['institution.list_questionnaire_notifications(uuid)',
                              'institution.notify_questionnaire_opened()']) f
      WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  ARRAY['ductus_app institution.list_questionnaire_notifications(uuid)'],
  'who executes what, besides the owners');
SELECT is((SELECT count(*)::int FROM pg_trigger
            WHERE tgname IN ('questionnaire_notify_insert', 'questionnaire_notify_update') AND tgenabled = 'O'),
  2, 'the two triggers exist and are enabled');

-- 2. Opening a draft tells the active students of the course and nobody else.
INSERT INTO ref SELECT 'qa', pg_temp.ask('vesna', $$ SELECT app.create_questionnaire({k1}, 'Izmišljeni upitnik', '[{"kind":"text","text":"Pitanje?"}]') $$);
SELECT is(pg_temp.notices(), 0, 'a draft tells nobody');
SELECT is(pg_temp.inbox('ana'), '', 'Ana has nothing yet');
SELECT is(pg_temp.ask('vesna', $$ SELECT app.set_questionnaire_state({qa}, 'open') $$), 'open', 'Vesna opens it');
SELECT is(pg_temp.notices(), 2, 'Ana and Dora are told, once each');
SELECT is((SELECT concat_ws(' ', read_at IS NULL, event_key = 'questionnaire_opened:' || (SELECT val FROM ref WHERE name = 'qa'),
                            target_id = (SELECT val::uuid FROM ref WHERE name = 'qa'))
             FROM institution.notification WHERE kind = 'questionnaire_opened' AND recipient_id = pg_temp.id('ana')),
  't t t', 'unread, keyed by the questionnaire, aimed at it');
SELECT is(pg_temp.inbox('ana'), 'questionnaire_opened:' || pg_temp.id('k1'), 'Ana sees it with the course');
SELECT is(pg_temp.inbox('dora'), 'questionnaire_opened:' || pg_temp.id('k1'), 'Dora sees it');
SELECT is(pg_temp.inbox('vesna'), '', 'the author, a teacher, is not told');
SELECT is(pg_temp.inbox('marko'), '', 'a teacher of another course is not told');
SELECT is(pg_temp.inbox('boris'), '', 'a student of no course is not told');
SELECT is(pg_temp.inbox('tomo'), '', 'a student of another institution is not told');

-- 3. Closing, and a refused reopening, tell nobody and never twice.
SELECT is(pg_temp.ask('vesna', $$ SELECT app.set_questionnaire_state({qa}, 'closed') $$), 'closed', 'Vesna closes it');
SELECT is(pg_temp.notices(), 2, 'closing tells nobody');
SELECT matches(pg_temp.ask('vesna', $$ SELECT app.set_questionnaire_state({qa}, 'open') $$), '^ZD409', 'a closed questionnaire is not opened again');
SELECT throws_ok($$ UPDATE institution.questionnaire SET state = 'open' WHERE id = (SELECT val::uuid FROM ref WHERE name = 'qa') $$,
  NULL, NULL, 'not even by a direct update');
SELECT is(pg_temp.notices(), 2, 'still one notification per student');
SELECT is(pg_temp.inbox('ana'), 'questionnaire_opened:' || pg_temp.id('k1'), 'the closed questionnaire stays in the list');

-- 4. A draft that is closed straight away is a different state path: nothing.
INSERT INTO ref SELECT 'qb', pg_temp.ask('vesna', $$ SELECT app.create_questionnaire({k1}, 'Izmišljeni drugi', '[{"kind":"text","text":"Pitanje?"}]') $$);
SELECT throws_ok($$ UPDATE institution.questionnaire SET state = 'closed' WHERE id = (SELECT val::uuid FROM ref WHERE name = 'qb') $$,
  NULL, NULL, 'a draft does not move to closed');
SELECT is(pg_temp.notices(), 2, 'draft to closed tells nobody');

-- 5. A member who has left is not told; a questionnaire inserted as open is; the author, a
-- student here, is not.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('dora') AND role = 'student';
INSERT INTO institution.questionnaire (id, institution_id, course_id, author_id, title, state)
VALUES ('00000000-0000-4000-8000-0000000000a1', pg_temp.id('fak_a'), pg_temp.id('k1'), pg_temp.id('ana'), 'Izmišljeni treći', 'open');
SELECT is(pg_temp.notified('dora'), 1, 'Dora, who left, is not told of the third');
SELECT is(pg_temp.notified('ana'), 1, 'Ana, the author of the third, is not told of it');
UPDATE institution.course_member SET member_to = NULL
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('dora') AND role = 'student';
INSERT INTO institution.questionnaire (id, institution_id, course_id, author_id, title, state)
VALUES ('00000000-0000-4000-8000-0000000000a2', pg_temp.id('fak_a'), pg_temp.id('k1'), pg_temp.id('vesna'), 'Izmišljeni četvrti', 'open');
SELECT is(pg_temp.notices(), 4, 'inserted as open: Ana and Dora are told of the fourth (one for Dora of the third was never made)');
SELECT is(pg_temp.notified('ana'), 2, 'Ana has the first and the fourth');
SELECT is(pg_temp.notified('dora'), 2, 'Dora has the first and the fourth');
SELECT is(pg_temp.notified('tomo') + pg_temp.notified('vesna') + pg_temp.notified('marko'), 0, 'nobody else');

-- 6. The list hides a row when the relation is gone, and takes only the caller''s own cursor.
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.list_questionnaire_notifications(NULL) $$), '2', 'Ana lists two');
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('ana') AND role = 'student';
SELECT is(pg_temp.inbox('ana'), '', 'a student who left the course sees nothing');
UPDATE institution.course_member SET member_to = NULL
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('ana') AND role = 'student';
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.list_questionnaire_notifications(NULL) $$), '2', 'and sees them again when back');
SELECT matches(pg_temp.ask('dora', format('SELECT * FROM institution.list_questionnaire_notifications(%L)',
    (SELECT id FROM institution.notification WHERE kind = 'questionnaire_opened' AND recipient_id = pg_temp.id('ana') LIMIT 1))), '^ZD403',
  'another student cannot use a notification as a cursor');
INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
  SELECT institution_id, recipient_id, 'comment_posted',
         'comment_posted:33333333-3333-4333-8333-333333333333', '33333333-3333-4333-8333-333333333333'
    FROM institution.notification WHERE kind = 'questionnaire_opened' AND recipient_id = pg_temp.id('ana') LIMIT 1;
SELECT matches(pg_temp.ask('ana', format('SELECT * FROM institution.list_questionnaire_notifications(%L)',
    (SELECT id FROM institution.notification WHERE kind = 'comment_posted' AND recipient_id = pg_temp.id('ana')))), '^ZD403',
  'her own notification of another kind is not a cursor here');
SELECT is(pg_temp.ask('ana', format('SELECT string_agg(id::text, '','') FROM institution.list_questionnaire_notifications(%L)',
    (SELECT id FROM institution.notification WHERE kind = 'questionnaire_opened' AND recipient_id = pg_temp.id('ana')
      ORDER BY created_at DESC, id DESC LIMIT 1))),
  (SELECT id::text FROM institution.notification WHERE kind = 'questionnaire_opened' AND recipient_id = pg_temp.id('ana')
    ORDER BY created_at ASC, id ASC LIMIT 1),
  'the newest as a cursor gives the page after it: the older one');
SELECT is(pg_temp.ask('ana', format('SELECT count(*)::text FROM institution.list_questionnaire_notifications(%L)',
    (SELECT id FROM institution.notification WHERE kind = 'questionnaire_opened' AND recipient_id = pg_temp.id('ana')
      ORDER BY created_at ASC, id ASC LIMIT 1))), '0', 'and the oldest as a cursor gives an empty page');
SELECT is(pg_temp.ask('anon', $$ SELECT count(*)::text FROM institution.list_questionnaire_notifications(NULL) $$) ~ '^ZD401',
  true, 'without a session it is refused');
SELECT is(pg_temp.ask('ana', format('SELECT institution.read_notification(%L)::text',
    (SELECT id FROM institution.notification WHERE kind = 'questionnaire_opened' AND recipient_id = pg_temp.id('ana') LIMIT 1))), 'true',
  'Ana marks one read with the existing read route');

-- 7. The web role cannot write the inbox.
SELECT matches(pg_temp.ask_as('ductus_app', 'ana', $$ INSERT INTO institution.notification
  (institution_id, recipient_id, kind, event_key, target_id)
  SELECT institution_id, recipient_id, kind, 'questionnaire_opened:' || gen_random_uuid(), target_id
    FROM institution.notification $$), '^42501', 'the web role cannot write a notification');

SELECT * FROM finish();
ROLLBACK;
