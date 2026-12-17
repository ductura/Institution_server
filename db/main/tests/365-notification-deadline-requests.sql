-- NF-S-PRODULJ-OBAV (Ductus#2074): a notification for the teachers of a work when a student asks for
-- a longer deadline or a late submission (deadline_request_new), and for the student when a teacher
-- approves or declines the request (deadline_request_decided); never on a withdrawal, never for the
-- actor, a teacher of another work or an administrator; listed only to the recipient while the
-- request exists and the relation holds (C-23); archived and snoozed like every other kind. The
-- retention sweep collaboration.purge_orphan_work_data removes the requests of a work that is gone
-- through app.delete_deadline_requests (D-12), unless the student still has a work in the
-- assignment. Personas of institution.inc and evidence-acceptance.inc (Vesna teaches K1, Ana and
-- Dora study in it and Ana writes doc-a for Z1, Marko teaches K2, Iva administers fak-a, Tomo is of
-- fak-b); every person, work, reason and date is invented.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

CREATE TEMP TABLE req (name text PRIMARY KEY, id uuid);
GRANT SELECT ON req TO PUBLIC;

-- The notifications of the two kinds, as recipient:kind:state of its request, sorted.
CREATE FUNCTION pg_temp.notes() RETURNS text LANGUAGE sql AS $$
  SELECT coalesce(string_agg(p.name || ':' || n.kind, ',' ORDER BY p.name, n.kind, n.created_at), '')
    FROM institution.notification n
    JOIN (SELECT t.name, pg_temp.id(t.name) AS id FROM tok t) p ON p.id = n.recipient_id
   WHERE n.kind IN ('deadline_request_new', 'deadline_request_decided')
$$;
-- What p_actor's list gives: kind:request name:request kind:state, by request name (one transaction:
-- every row has the same time, so the order of the page is by id).
CREATE FUNCTION pg_temp.list(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$
    SELECT coalesce(string_agg(l.kind || ':' || r.name || ':' || l.request_kind || ':' || l.state, ',' ORDER BY r.name), '')
      FROM institution.list_deadline_request_notifications(NULL) l
      LEFT JOIN req r ON r.id = l.request_id $q$)
$$;

-- 1. Catalogue.
SELECT is((SELECT string_agg(concat_ws(' ', p.oid::regprocedure, pg_get_userbyid(p.proowner), p.prosecdef::text,
                                       'search_path=""' = ANY (p.proconfig)), '; ' ORDER BY p.oid::regprocedure::text)
             FROM pg_proc p
            WHERE p.oid IN ('institution.list_deadline_request_notifications(uuid)'::regprocedure,
                            'institution.notify_deadline_request()'::regprocedure,
                            'app.student_assignment_has_work(uuid,uuid)'::regprocedure)),
  'app.student_assignment_has_work(uuid,uuid) ductus_evidence true t; '
  || 'institution.list_deadline_request_notifications(uuid) ductus_identity true t; '
  || 'institution.notify_deadline_request() ductus_identity true t',
  'the three functions are SECURITY DEFINER with an empty search_path, of their owners');
SELECT is(
  (SELECT string_agg(r || ' ' || f, ', ' ORDER BY r, f)
     FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_retention', 'ductus_auth', 'ductus_evidence',
                       'ductus_identity', 'public']) r
     CROSS JOIN unnest(ARRAY['institution.list_deadline_request_notifications(uuid)',
                             'institution.notify_deadline_request()',
                             'app.student_assignment_has_work(uuid,uuid)']) f
    WHERE has_function_privilege(r, f, 'EXECUTE')
      AND NOT (r = 'ductus_identity' AND f LIKE 'institution.%')
      AND NOT (r = 'ductus_evidence' AND f LIKE 'app.student_assignment_has_work%')),
  'ductus_app institution.list_deadline_request_notifications(uuid), '
    || 'ductus_identity app.student_assignment_has_work(uuid,uuid)',
  'the list is for the web role only, the work check for the identity role only, the trigger for nobody');
SELECT is((institution.notification_kind_order())[20:22],
  ARRAY['mentor_substitute', 'deadline_request_new', 'deadline_request_decided'],
  'the two kinds follow every kind stored before (institution_announcement, 20261223760000, comes after them)');
SELECT is((SELECT string_agg(t.tgname || ' ' || t.tgtype, ',') FROM pg_trigger t
            WHERE t.tgrelid = 'institution.deadline_request'::regclass AND t.tgname = 'deadline_request_notify'),
  'deadline_request_notify 21', 'one row trigger after each insert and update of a request');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'institution', 'CREATE')
          AND NOT has_schema_privilege('ductus_identity', 'collaboration', 'CREATE')
          AND NOT has_schema_privilege('ductus_evidence', 'app', 'CREATE'),
  'after the migration no role keeps the CREATE it was given for it');

-- 2. A new request, of either route: every teacher of the work, never the student or anybody else.
INSERT INTO req SELECT 'a1', pg_temp.ask('ana', $$
  SELECT id::text FROM institution.request_deadline_change({z1}, 'extension', now() + interval '40 days', 'Bolest u obitelji.') $$)::uuid;
INSERT INTO req SELECT 'd1', pg_temp.ask('dora', $$
  SELECT id::text FROM institution.request_deadline_extension({z1}, 'technical', 'Kvar računala.', now() + interval '35 days') $$)::uuid;
SELECT is(pg_temp.notes(), 'vesna:deadline_request_new,vesna:deadline_request_new',
  'Vesna, the teacher of Z1, is told of both requests; Ana, Dora, Marko and Iva are not');
SELECT is((SELECT string_agg((n.event_key = 'deadline_request_new:' || r.id AND n.target_id = pg_temp.id('z1')
                             AND n.institution_id = pg_temp.id('fak_a'))::text, ',')
             FROM institution.notification n JOIN req r ON n.event_key LIKE '%' || r.id::text
            WHERE n.kind = 'deadline_request_new'),
  'true,true', 'each names its request in the key and the assignment as target, nothing else');
SELECT matches(pg_temp.ask('ana', $$ SELECT id::text FROM institution.request_deadline_change({z1}, 'extension', now() + interval '41 days', 'Opet.') $$),
  '^ZD409', 'a second open request is refused');
SELECT is((SELECT count(*)::int FROM institution.notification WHERE kind = 'deadline_request_new'), 2,
  'one notification per request and teacher');

-- 3. The list: the recipient's own, with the request's kind and state, never the reason.
SELECT is(pg_temp.list('vesna'), 'deadline_request_new:a1:extension:pending,deadline_request_new:d1:extension:pending',
  'Vesna lists both');
SELECT is(pg_temp.ask('vesna', $$ SELECT string_agg(l.student_id::text, ',' ORDER BY l.student_id) FROM institution.list_deadline_request_notifications(NULL) l $$),
  (SELECT string_agg(i::text, ',' ORDER BY i) FROM unnest(ARRAY[pg_temp.id('ana'), pg_temp.id('dora')]) i),
  'each with the student who asked');
SELECT is(pg_temp.list(a.name), '', a.name || ' lists nothing')
  FROM (VALUES ('ana'), ('dora'), ('marko'), ('iva'), ('tomo')) AS a (name);
SELECT is(pg_temp.ask('anon', $$ SELECT count(*)::text FROM institution.list_deadline_request_notifications(NULL) $$),
  'ZD401: not authenticated', 'without a session nothing is listed');
SELECT is(pg_temp.ask('marko', format('SELECT count(*)::text FROM institution.list_deadline_request_notifications(%L)',
    (SELECT id FROM institution.notification WHERE kind = 'deadline_request_new' LIMIT 1))),
  'ZD403: forbidden', 'a cursor that is somebody else''s is refused');
SELECT is(pg_temp.ask('vesna', format('SELECT count(*)::text FROM institution.list_deadline_request_notifications(%L)',
    pg_temp.ask('vesna', 'SELECT id::text FROM institution.list_deadline_request_notifications(NULL) LIMIT 1'))),
  '1', 'the cursor of the first row continues after it');

-- 4. A decision tells the student who asked; a withdrawal tells nobody.
SELECT is(pg_temp.ask('vesna', format($$ SELECT state FROM institution.decide_deadline_request({z1}, %L, 'approve', 'justified', 'U redu.') $$,
    (SELECT id FROM req WHERE name = 'a1'))), 'approved', 'Vesna approves Ana''s request');
SELECT is(pg_temp.ask('vesna', format($$ SELECT state FROM institution.decide_deadline_request({z1}, %L, 'decline', NULL, NULL) $$,
    (SELECT id FROM req WHERE name = 'd1'))), 'declined', 'and declines Dora''s');
INSERT INTO req SELECT 'd2', pg_temp.ask('dora', $$
  SELECT id::text FROM institution.request_deadline_change({z1}, 'late_exception', now() + interval '45 days', 'Novi razlog.') $$)::uuid;
SELECT is(pg_temp.ask('dora', format('SELECT state FROM institution.withdraw_deadline_request({z1}, %L)',
    (SELECT id FROM req WHERE name = 'd2'))), 'withdrawn', 'Dora asks again and withdraws');
SELECT is(pg_temp.notes(),
  'ana:deadline_request_decided,dora:deadline_request_decided,vesna:deadline_request_new,vesna:deadline_request_new,vesna:deadline_request_new',
  'Ana and Dora are told of the decisions, Vesna of the third request; nobody of the withdrawal');
SELECT is(pg_temp.list('ana'), 'deadline_request_decided:a1:extension:approved', 'Ana lists her decision');
SELECT is(pg_temp.list('dora'), 'deadline_request_decided:d1:extension:declined', 'Dora lists only hers');
SELECT is(pg_temp.list('vesna'),
  'deadline_request_new:a1:extension:approved,deadline_request_new:d1:extension:declined,deadline_request_new:d2:late_exception:withdrawn',
  'Vesna''s list gives each request''s state now');
-- A repeated event never writes twice (UNIQUE (recipient_id, event_key)).
SELECT lives_ok($$ INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id)
                   SELECT n.institution_id, n.recipient_id, n.kind, n.event_key, n.target_id FROM institution.notification n
                    WHERE n.kind = 'deadline_request_decided' ON CONFLICT (recipient_id, event_key) DO NOTHING $$,
  'a second notice of the same decision is a no-op');
SELECT is((SELECT count(*)::int FROM institution.notification WHERE kind = 'deadline_request_decided'), 2, 'still two');

-- 5. Archive, snooze and restore like every other kind; somebody else's is not found.
SELECT is(pg_temp.ask('ana', format('SELECT institution.archive_notification(%L)::text',
    (SELECT id FROM institution.notification WHERE kind = 'deadline_request_decided' AND recipient_id = pg_temp.id('ana')))),
  '', 'Ana archives her notice');
SELECT is((SELECT archived_at IS NOT NULL FROM institution.notification
            WHERE kind = 'deadline_request_decided' AND recipient_id = pg_temp.id('ana')), true, 'archived');
SELECT is(pg_temp.ask('vesna', format('SELECT institution.snooze_notification(%L, now() + interval ''1 day'')::text',
    (SELECT n.id FROM institution.notification n JOIN req r ON n.event_key = 'deadline_request_new:' || r.id WHERE r.name = 'a1'))),
  '', 'Vesna snoozes one');
SELECT matches(pg_temp.ask('dora', format('SELECT institution.archive_notification(%L)::text',
    (SELECT id FROM institution.notification WHERE kind = 'deadline_request_decided' AND recipient_id = pg_temp.id('ana')))),
  '^ZD403', 'Dora cannot archive Ana''s');
SELECT is(pg_temp.list('ana'), 'deadline_request_decided:a1:extension:approved', 'an archived notice stays in the list');

-- 6. Retention (D-12): the sweep removes the requests of a work that is gone, with their trail,
-- unless the student still has a work in the assignment. Dora has no document of Z1; Ana has doc-a.
SELECT is(app.student_assignment_has_work(pg_temp.id('z1'), pg_temp.id('ana')), true, 'Ana has a work in Z1');
SELECT is(app.student_assignment_has_work(pg_temp.id('z1'), pg_temp.id('dora')), false, 'Dora has none');
SELECT is(app.student_assignment_has_work(pg_temp.id('z3'), pg_temp.id('ana')), false, 'nor has Ana in Z3');
INSERT INTO collaboration.work_review (institution_id, document_id, teacher_id, assignment_id, owner_id, reviewed_revision)
VALUES (pg_temp.id('fak_a'), 'doc-gone-dora', pg_temp.id('vesna'), pg_temp.id('z1'), pg_temp.id('dora'), 1),
       (pg_temp.id('fak_a'), 'doc-gone-ana', pg_temp.id('vesna'), pg_temp.id('z1'), pg_temp.id('ana'), 1);

CREATE FUNCTION pg_temp.purge(p_keep boolean) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_result text;
BEGIN
  BEGIN
    SET LOCAL ROLE ductus_retention;
    v_result := collaboration.purge_orphan_work_data()::text;
    IF p_keep THEN RAISE EXCEPTION USING ERRCODE = 'ZX001'; END IF;
  EXCEPTION WHEN SQLSTATE 'ZX001' THEN
    NULL;
  END;
  RESET ROLE;
  RETURN v_result;
END
$$;
CREATE FUNCTION pg_temp.requests() RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('|',
    (SELECT count(*) FROM institution.deadline_request WHERE student_id = pg_temp.id('dora')),
    (SELECT count(*) FROM audit.deadline_request_event WHERE student_id = pg_temp.id('dora')),
    (SELECT count(*) FROM institution.deadline_request WHERE student_id = pg_temp.id('ana')),
    (SELECT count(*) FROM audit.deadline_request_event WHERE student_id = pg_temp.id('ana')))
$$;
SELECT is(pg_temp.requests(), '2|4|1|2', 'before: Dora''s two requests with four trail rows, Ana''s one with two');
-- Two review marks, Dora's two requests and their four trail rows.
SELECT is(pg_temp.purge(true), '8', 'the dry run counts the review marks and Dora''s requests with their trail');
SELECT is(pg_temp.requests(), '2|4|1|2', 'and keeps every row');
SELECT is(pg_temp.purge(false), '8', 'the sweep removes them');
SELECT is(pg_temp.requests(), '0|0|1|2', 'Dora''s requests and trail are gone; Ana''s stay with her live work');
SELECT is(pg_temp.list('dora'), '', 'Dora''s notice of a request that is gone is no longer listed');
SELECT is(pg_temp.list('vesna'), 'deadline_request_new:a1:extension:approved', 'nor are Vesna''s');
SELECT is(pg_temp.purge(false), '0', 'a second sweep finds nothing');

-- 7. A teacher who leaves the course no longer lists the notices of its works.
UPDATE institution.course_member SET member_to = now()
 WHERE user_id = pg_temp.id('vesna') AND role = 'teacher' AND member_to IS NULL
   AND course_id = (SELECT course_id FROM institution.assignment WHERE id = pg_temp.id('z1'));
SELECT is(pg_temp.list('vesna'), '', 'Vesna, no longer a teacher of Z1, lists nothing');

SELECT * FROM finish();
ROLLBACK;
