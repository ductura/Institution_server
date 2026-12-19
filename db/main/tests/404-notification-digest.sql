-- POST-SRV-SAZETAK (migration 20261225210000): the digest of a person's notifications
-- (institution.list_notification_digests). Once in a period one notification of the kind
-- notification_digest is made, with the number of unread notifications in each group, never any
-- text; nothing unread makes no digest. Only the person sees their own digest.
-- Personas of institution.inc, all invented: fak-a has Vesna and Marko (teachers), Ana and Dora
-- (students of K1); fak-b has Tomo (student of K3).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- A zone whose local hour now is below 23 (so the next hour is still today) and that hour.
INSERT INTO ref (name, val)
SELECT 'tz', CASE WHEN extract(hour FROM now() AT TIME ZONE 'UTC') = 23 THEN 'Etc/GMT+1' ELSE 'UTC' END;
INSERT INTO ref (name, val)
SELECT 'h', extract(hour FROM now() AT TIME ZONE (SELECT val FROM ref WHERE name = 'tz'))::int::text;
CREATE FUNCTION pg_temp.r(p_name text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT val FROM ref WHERE name = p_name
$$;

-- The caller's digests: frequency|rokovi,komentari,predaje,poruke,mentorstvo,ustanova,sustav|read,
-- newest first; '-' for none.
CREATE FUNCTION pg_temp.digests(p_actor text, p_args text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(concat_ws('|', d.kind, d.frequency,
             concat_ws(',', d.rokovi, d.komentari, d.predaje, d.poruke, d.mentorstvo, d.ustanova, d.sustav),
             (d.read_at IS NOT NULL)::text), ' ; ' ORDER BY d.created_at DESC, d.id DESC), '-')
      FROM institution.list_notification_digests(%s) d $q$, p_args))
$$;
-- Daily, at the given hour, in the test zone, weeks from Monday.
CREATE FUNCTION pg_temp.daily(p_actor text, p_hour integer) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.digests(p_actor, format('NULL, %L, %s, %L, %L', 'daily', p_hour, pg_temp.r('tz'), 'monday'))
$$;
CREATE FUNCTION pg_temp.stored(p_actor text) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::integer FROM institution.notification n
   WHERE n.recipient_id = pg_temp.id(p_actor) AND n.kind = 'notification_digest'
$$;
-- One notification of p_kind for p_actor, optionally read, archived or snoozed.
CREATE FUNCTION pg_temp.notify(p_actor text, p_kind text, p_state text DEFAULT 'unread') RETURNS void
LANGUAGE sql AS $$
  INSERT INTO institution.notification (institution_id, recipient_id, kind, event_key, target_id,
                                        read_at, archived_at, snoozed_until)
  SELECT p.institution_id, p.id, p_kind, p_kind || ':' || t.v, t.v,
         CASE p_state WHEN 'read' THEN now() END,
         CASE p_state WHEN 'archived' THEN now() END,
         CASE p_state WHEN 'snoozed' THEN now() + interval '1 day' END
    FROM person p, (SELECT gen_random_uuid() AS v) t WHERE p.name = p_actor
$$;

-- Nothing from the fixture is counted.
DELETE FROM institution.notification;

-- 1. Privileges and the store.
SELECT ok(p.prosecdef AND 'search_path=""' = ANY (p.proconfig),
  'list_notification_digests is SECURITY DEFINER with an empty search_path')
  FROM pg_proc p WHERE p.oid = 'institution.list_notification_digests(uuid,text,integer,text,text)'::regprocedure;
SELECT bag_eq($$
  SELECT f || ' ' || r FROM unnest(ARRAY['institution.list_notification_digests(uuid,text,integer,text,text)',
                                         'institution.notification_kind_group(text)']) AS f
   CROSS JOIN unnest(ARRAY['public', 'ductus_app', 'ductus_evidence', 'ductus_worker',
                           'ductus_retention', 'ductus_auth']) AS r
   WHERE has_function_privilege(r, f, 'EXECUTE') $$,
  $$ VALUES ('institution.list_notification_digests(uuid,text,integer,text,text) ductus_app') $$,
  'only the web role calls the list; nobody but the owner the group of a kind');
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner) = 'ductus_identity'
          AND NOT has_table_privilege('ductus_app', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'notification_digest: forced RLS, owned by the identity owner, no privilege for the web role')
  FROM pg_class c WHERE c.oid = 'institution.notification_digest'::regclass;
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.notification_digest'),
  '42501: permission denied for table notification_digest', 'the web role reads no digest directly');
SELECT is((institution.notification_kind_order())[24], 'notification_digest',
  'the new kind ends the order, after institution_announcement (20261223770000)');
SELECT is_empty($$
  SELECT k FROM unnest(institution.notification_kind_order()) k
   WHERE k <> 'notification_digest'
     AND NOT coalesce(institution.notification_kind_group(k) = ANY
         (ARRAY['rokovi', 'komentari', 'predaje', 'poruke', 'mentorstvo', 'ustanova', 'sustav']), false) $$,
  'every kind but the digest is in one group of the settings');
SELECT is(institution.notification_kind_group('notification_digest'), NULL, 'a digest is in no group');
SELECT is(
  (SELECT string_agg(a, ',' ORDER BY o)
     FROM pg_proc p, unnest(p.proargnames) WITH ORDINALITY AS u (a, o)
    WHERE p.oid = 'institution.list_notification_digests(uuid,text,integer,text,text)'::regprocedure AND o > 5),
  'id,kind,frequency,period_start,rokovi,komentari,predaje,poruke,mentorstvo,ustanova,sustav,created_at,read_at',
  'a digest is numbers and times only: no text of a work or a message');

-- 2. Nothing unread: no digest. Ana's read, archived, snoozed and muted notifications count as none.
SELECT pg_temp.notify('ana', 'comment_posted', 'read');
SELECT pg_temp.notify('ana', 'comment_posted', 'archived');
SELECT pg_temp.notify('ana', 'comment_posted', 'snoozed');
INSERT INTO institution.notification_muted_kinds (user_id, institution_id, kinds)
SELECT p.id, p.institution_id, ARRAY['message_posted'] FROM person p WHERE p.name = 'ana';
SELECT pg_temp.notify('ana', 'message_posted');
SELECT is(pg_temp.daily('ana', pg_temp.r('h')::int), '-', 'nothing unread makes no digest');
SELECT is(pg_temp.stored('ana'), 0, 'and nothing is stored: an empty digest is never made');

-- 3. Unread in three groups: one digest with the counts.
SELECT pg_temp.notify('ana', 'comment_posted');
SELECT pg_temp.notify('ana', 'comment_posted');
SELECT pg_temp.notify('ana', 'deadline_request_new');
SELECT pg_temp.notify('ana', 'conversation_message');
SELECT pg_temp.notify('ana', 'retention_warning');
SELECT is(pg_temp.digests('ana', format('NULL, %L, %s, %L, %L', 'off', 'NULL', 'NULL', 'NULL')), '-',
  'with the digest off nothing is made');
SELECT is(pg_temp.daily('ana', pg_temp.r('h')::int), 'notification_digest|daily|1,2,0,1,0,0,1|false',
  'the period has started: one unread digest, the unread count of each group');
SELECT is(pg_temp.stored('ana'), 1, 'one row');
SELECT is(pg_temp.ask('ana', format($q$
    SELECT (d.period_start = date_trunc('hour', now() AT TIME ZONE %L) AT TIME ZONE %L)::text
      FROM institution.list_notification_digests(NULL, 'daily', %s, %L, 'monday') d $q$,
    pg_temp.r('tz'), pg_temp.r('tz'), pg_temp.r('h'), pg_temp.r('tz'))),
  'true', 'the period starts at the chosen hour today, in the chosen zone');

-- 4. Once in a period: reading again, or with another hour of the same local day, makes none.
SELECT is(pg_temp.daily('ana', pg_temp.r('h')::int), 'notification_digest|daily|1,2,0,1,0,0,1|false',
  'the second read lists the same digest');
SELECT is(pg_temp.daily('ana', 0), 'notification_digest|daily|1,2,0,1,0,0,1|false',
  'a period that started earlier the same local day is the same period');
SELECT is(pg_temp.stored('ana'), 1, 'still one row');

-- 5. The next hour has not come today: the period is yesterday's, a new one. The first digest is
-- unread and is not counted in the second.
SELECT is(pg_temp.daily('ana', pg_temp.r('h')::int + 1),
  'notification_digest|daily|1,2,0,1,0,0,1|false ; notification_digest|daily|1,2,0,1,0,0,1|false',
  'yesterday''s period gives its own digest, which does not count the first');
SELECT is(pg_temp.stored('ana'), 2, 'two rows, one per period');

-- 6. Weekly: the period starts on the first day of the week, at the hour, in the past week.
SELECT pg_temp.notify('marko', 'submission_received');
SELECT is(pg_temp.ask('marko', format($q$
    SELECT concat_ws('|', d.frequency, extract(isodow FROM d.period_start AT TIME ZONE 'Europe/Zagreb'),
             extract(hour FROM d.period_start AT TIME ZONE 'Europe/Zagreb'),
             (d.period_start <= now() AND d.period_start > now() - interval '7 days')::text)
      FROM institution.list_notification_digests(NULL, 'weekly', 3, 'Europe/Zagreb', 'sunday') d $q$)),
  'weekly|7|3|true', 'a weekly digest from Sunday 03:00 in Zagreb, within the last seven days');

-- 7. Only one's own: Dora gets her own count, never Ana's; Vesna and Tomo none.
SELECT pg_temp.notify('dora', 'course_announcement');
SELECT is(pg_temp.daily('dora', pg_temp.r('h')::int), 'notification_digest|daily|0,0,0,0,0,1,0|false',
  'Dora''s digest counts only her own notification');
SELECT is(pg_temp.daily('vesna', pg_temp.r('h')::int), '-', 'Vesna, teacher of K1, reads no digest of Ana''s');
SELECT is(pg_temp.daily('tomo', pg_temp.r('h')::int), '-', 'Tomo of another institution reads none');
SELECT is(pg_temp.stored('vesna') + pg_temp.stored('tomo'), 0, 'and none is made for them');
SELECT is(pg_temp.ask('dora', format('SELECT count(*)::text FROM institution.list_notification_digests(%L::uuid, %L, %s, %L, %L)',
    (SELECT n.id FROM institution.notification n WHERE n.recipient_id = pg_temp.id('ana')
       AND n.kind = 'notification_digest' ORDER BY n.created_at LIMIT 1), 'off', 'NULL', 'UTC', 'monday')),
  'ZD403: forbidden', 'Dora cannot page with Ana''s digest');
SELECT is(pg_temp.ask('ana', format('SELECT institution.read_notification(%L::uuid)::text',
    (SELECT n.id FROM institution.notification n WHERE n.recipient_id = pg_temp.id('dora')
       AND n.kind = 'notification_digest'))),
  'false', 'Ana cannot mark Dora''s digest read');
SELECT is(pg_temp.ask('ana', format('SELECT institution.archive_notification(%L::uuid)::text',
    (SELECT n.id FROM institution.notification n WHERE n.recipient_id = pg_temp.id('dora')
       AND n.kind = 'notification_digest'))),
  'ZD403: forbidden', 'nor archive it');

-- 8. The cursor of one's own digest pages on; the owner archives and reads it.
SELECT is(pg_temp.ask('ana', format('SELECT count(*)::text FROM institution.list_notification_digests(%L::uuid, %L, %s, %L, %L)',
    (SELECT n.id FROM institution.notification n WHERE n.recipient_id = pg_temp.id('ana')
       AND n.kind = 'notification_digest' ORDER BY n.created_at DESC, n.id DESC LIMIT 1), 'off', 'NULL', 'UTC', 'monday')),
  '1', 'after the newest digest comes the older one');
SELECT is(pg_temp.ask('ana', format('SELECT institution.archive_notification(%L::uuid)::text',
    (SELECT n.id FROM institution.notification n WHERE n.recipient_id = pg_temp.id('ana')
       AND n.kind = 'notification_digest' ORDER BY n.created_at LIMIT 1))),
  '', 'Ana archives her own digest');

-- 9. Without a session, and values outside the settings.
SELECT is(pg_temp.daily('anon', 8), 'ZD401: not authenticated', 'without a session the read is refused');
SELECT is(pg_temp.digests('ana', c.args), 'ZD422: invalid input', 'refused: ' || c.label)
  FROM (VALUES
    ($$NULL, 'hourly', 8, 'UTC', 'monday'$$, 'an unknown frequency'),
    ($$NULL, NULL, 8, 'UTC', 'monday'$$, 'no frequency'),
    ($$NULL, 'daily', 24, 'UTC', 'monday'$$, 'hour 24'),
    ($$NULL, 'daily', -1, 'UTC', 'monday'$$, 'hour -1'),
    ($$NULL, 'daily', 8, 'Mars/Olympus', 'monday'$$, 'an unknown zone'),
    ($$NULL, 'weekly', 8, 'UTC', 'friday'$$, 'an unknown first day')) AS c (args, label);
SELECT is(pg_temp.stored('ana'), 2, 'a refused read makes nothing');

SELECT * FROM finish();
ROLLBACK;
