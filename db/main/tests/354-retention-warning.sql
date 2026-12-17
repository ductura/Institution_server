-- NF-S-ROK-BRISANJA-SRV (migration 20261223370000): 30 days before an own work
-- is deleted under its retention period, its owner reads one notification
-- (kind retention_warning), made when the list of the kind is read, once per
-- work. The days are the owner decision D-30, still open: app.work_retention_days
-- is NULL and no work has a date. This test sets the days only inside its own
-- transaction (pg_temp.days) and rolls them back.
-- Personas of institution.inc and evidence-acceptance.inc, all invented: Ana has
-- doc-a on Z1 of K1 (Vesna teaches K1); Dora, also of K1, has no work.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SELECT no_plan();

-- The days a work is kept, for this transaction only; NULL as the migration has it.
CREATE FUNCTION pg_temp.days(p_days integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format(
    'CREATE OR REPLACE FUNCTION app.work_retention_days() RETURNS integer LANGUAGE sql STABLE '
    'AS $f$ SELECT %s::integer $f$', coalesce(p_days::text, 'NULL'));
END
$$;
-- The list of the kind as p_actor reads it: per row the work and the whole days to
-- its deletion, newest first; '-' for none.
CREATE FUNCTION pg_temp.warnings(p_actor text, p_before text DEFAULT 'NULL') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(concat_ws('|', w.kind, w.document_id,
             round(extract(epoch FROM w.deletes_at - now()) / 86400)::int,
             (w.target_id = {z1})::text, (w.read_at IS NULL)::text), ' ; '), '-')
      FROM institution.list_retention_warning_notifications(%s) w $q$, p_before))
$$;
-- The rows of the kind stored for p_actor.
CREATE FUNCTION pg_temp.stored(p_actor text) RETURNS text LANGUAGE sql AS $$
  SELECT count(*)::text || ':' || coalesce(string_agg(n.event_key, ','), '-')
    FROM institution.notification n
   WHERE n.recipient_id = pg_temp.id(p_actor) AND n.kind = 'retention_warning'
$$;
CREATE FUNCTION pg_temp.req() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT id::text FROM evidence.submission_request WHERE document_id = 'doc-a'
$$;

-- 1. A work without a submission has no date, whatever the days.
SELECT pg_temp.days(29);
SELECT is(pg_temp.warnings('ana'), '-', 'a work never submitted has no date of deletion');
SELECT is(pg_temp.stored('ana'), '0:-', 'and makes no notification');

-- 2. Ana submits doc-a (the RPCs of 065-work-submitted.sql).
SELECT is(pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64), repeat('d', 64),
  repeat('b', 64)), 'reserved', 'fixture: Ana commits revision 1');
SELECT is(pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$), 'requested',
  'fixture: Ana requests revision 1');
SELECT is(pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)', pg_temp.req(),
  pg_temp.h('d'))), 'recorded', 'fixture: the submission of revision 1 is recorded');

-- 3. D-30 open: no days, no date, no notification.
SELECT pg_temp.days(NULL);
SELECT is(pg_temp.warnings('ana'), '-', 'while D-30 is open no work has a date of deletion');
SELECT is(pg_temp.stored('ana'), '0:-', 'and no notification is made');

-- 4. Deleted in 31 days: not yet.
SELECT pg_temp.days(31);
SELECT is(pg_temp.warnings('ana'), '-', 'a work deleted in 31 days gives no notification');
SELECT is(pg_temp.stored('ana'), '0:-', 'nothing is stored 31 days before');

-- 5. Deleted in 29 days: one notification, the work and its date only.
SELECT pg_temp.days(29);
SELECT is(pg_temp.warnings('ana'), 'retention_warning|doc-a|29|true|true',
          'a work deleted in 29 days gives one unread notification: the work and its date');
SELECT is(pg_temp.stored('ana'), '1:retention_warning:' || pg_temp.id('z1'),
          'one row, keyed by the assignment of the work');
SELECT is(pg_temp.warnings('dora'), '-', 'Dora of the same course reads nothing of Ana''s work');
SELECT is(pg_temp.warnings('vesna'), '-', 'Vesna, teacher of K1, reads nothing of Ana''s work');
SELECT is(pg_temp.stored('vesna'), '0:-', 'and the teacher is never told');

-- 6. Idempotent: reading again makes no second row and keeps the same id.
CREATE TEMP TABLE first_id AS
  SELECT id FROM institution.notification WHERE recipient_id = pg_temp.id('ana') AND kind = 'retention_warning';
SELECT is(pg_temp.warnings('ana'), 'retention_warning|doc-a|29|true|true', 'the second read lists the same');
SELECT is(pg_temp.warnings('ana'), 'retention_warning|doc-a|29|true|true', 'and the third');
SELECT is(pg_temp.stored('ana'), '1:retention_warning:' || pg_temp.id('z1'), 'still one row for the work');
SELECT is((SELECT id FROM institution.notification WHERE recipient_id = pg_temp.id('ana')
             AND kind = 'retention_warning'), (SELECT id FROM first_id), 'with the same id');
SELECT is(pg_temp.ask('ana', format('SELECT institution.read_notification(%L::uuid)::text',
  (SELECT id FROM first_id))), 'true', 'fixture: Ana reads the notification');
SELECT is(pg_temp.warnings('ana'), 'retention_warning|doc-a|29|true|false', 'it stays read');

-- 7. The cursor: the caller's own row of the kind pages on; anything else is ZD403.
SELECT is(pg_temp.warnings('ana', quote_literal((SELECT id FROM first_id)) || '::uuid'), '-',
          'nothing is older than the only row');
SELECT is(pg_temp.warnings('dora', quote_literal((SELECT id FROM first_id)) || '::uuid'),
          'ZD403: forbidden', 'Dora cannot page with Ana''s row');
SELECT is(pg_temp.warnings('ana', '''00000000-0000-4000-8000-0000000027ff''::uuid'),
          'ZD403: forbidden', 'an unknown cursor is ZD403');

-- 8. The date has passed: the row stays, the list leaves it out.
SELECT pg_temp.days(-1);
SELECT is(pg_temp.warnings('ana'), '-', 'a work whose date has passed is left out of the list');
SELECT is(pg_temp.stored('ana'), '1:retention_warning:' || pg_temp.id('z1'), 'the row itself stays');
SELECT pg_temp.days(29);

-- 9. A work that no longer exists is gone from the list (retention removes the
-- document; the test removes Ana's rows without the append-only triggers).
SAVEPOINT gone;
SET LOCAL session_replication_role = replica;
DELETE FROM evidence.document_revision WHERE document_id = 'doc-a';
DELETE FROM evidence.document WHERE id = 'doc-a';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.warnings('ana'), '-', 'a deleted work gives no notification');
SET LOCAL session_replication_role = replica;
DELETE FROM institution.notification WHERE recipient_id = pg_temp.id('ana') AND kind = 'retention_warning';
SET LOCAL session_replication_role = origin;
SELECT is(pg_temp.warnings('ana'), '-', 'and none is made again for it');
SELECT is(pg_temp.stored('ana'), '0:-', 'nothing is stored for a deleted work');
ROLLBACK TO SAVEPOINT gone;
SELECT is(pg_temp.warnings('ana'), 'retention_warning|doc-a|29|true|false', 'fixture: the work is back');

-- 10. A submission returned for revision (as a withdrawn one) is no live submission: no
-- date. The test writes the return itself, as the teacher's RPC would.
INSERT INTO evidence.submission_return
  (submission_id, institution_id, principal_id, assignment_id, document_id, returned_by, comment)
SELECT s.id, s.institution_id, s.principal_id, s.assignment_id, 'doc-a', pg_temp.id('vesna'), 'Izmišljeni komentar.'
  FROM evidence.submission s WHERE s.principal_id = pg_temp.id('ana');
SELECT is(pg_temp.warnings('ana'), '-', 'a work with no live submission is left out of the list');

-- 11. Without a session the read is refused; the helper is not the web role's.
SELECT is(pg_temp.warnings('anon'), 'ZD401: not authenticated', 'without a session the read is refused');
SELECT is(pg_temp.ask('ana', $$ SELECT count(*)::text FROM app.own_retention_works() $$),
          '42501: permission denied for function own_retention_works',
          'the web role cannot call app.own_retention_works');
SELECT is(pg_temp.ask('ana', $$ SELECT app.work_retention_days()::text $$),
          '42501: permission denied for function work_retention_days',
          'nor app.work_retention_days');

-- 12. The kind is allowed and ordered; the functions as declared, one grant each.
-- NF-A-MENTOR-ZAMJENA-SRV (20261223600000) appends mentor_substitute after it, NF-S-PRODULJ-OBAV
-- (20261223640000) the two deadline request kinds and NF-A-OBAVIJEST-SRV (20261223760000)
-- institution_announcement after those, so the kind keeps its
-- place right after conversation_message instead of ending the order.
SELECT is((institution.notification_kind_order())[18:19], ARRAY['conversation_message', 'retention_warning'],
          'the kind follows conversation_message in the order');
SELECT is_empty($$
  SELECT p.oid::regprocedure::text FROM pg_proc p
   WHERE p.oid IN ('institution.list_retention_warning_notifications(uuid)'::regprocedure,
                   'app.own_retention_works()'::regprocedure)
     AND (NOT p.prosecdef OR p.proconfig::text <> '{"search_path=\"\""}') $$,
  'both are SECURITY DEFINER with an empty search_path');
SELECT bag_eq($$
  SELECT f || ' ' || r FROM unnest(ARRAY['institution.list_retention_warning_notifications(uuid)',
                                         'app.own_retention_works()', 'app.work_retention_days()']) AS f
   CROSS JOIN unnest(ARRAY['public', 'ductus_app', 'ductus_identity', 'ductus_evidence', 'ductus_worker',
                           'ductus_retention', 'ductus_auth']) AS r
   WHERE has_function_privilege(r, f, 'EXECUTE')
     AND r <> (SELECT pg_get_userbyid(p.proowner)::text FROM pg_proc p WHERE p.oid = f::regprocedure) $$,
  $$ VALUES ('institution.list_retention_warning_notifications(uuid) ductus_app'),
            ('app.own_retention_works() ductus_identity') $$,
  'the web role calls the list, only its owner role the helper, nobody the days');
SELECT is(
  (SELECT string_agg(a, ',' ORDER BY o)
     FROM pg_proc p, unnest(p.proargnames) WITH ORDINALITY AS u (a, o)
    WHERE p.oid = 'institution.list_retention_warning_notifications(uuid)'::regprocedure AND o > 1),
  'id,kind,target_id,document_id,deletes_at,created_at,read_at',
  'the list returns the work and its date, nothing of its content or record');

SELECT * FROM finish();
ROLLBACK;
