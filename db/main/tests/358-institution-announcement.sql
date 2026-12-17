-- NF-A-OBAVIJEST-SRV (migration 20261223760000): an administrator's announcement to the whole
-- institution or to part of it (institution.post_institution_announcement), the recipient's own list
-- (institution.list_institution_announcement_notifications) and the line in the administrator's log.
-- Personas of institution.inc, all invented: fak-a has Iva (administrator), Vesna and Marko
-- (confirmed teachers), Nina (teacher role nobody confirmed), Ana and Dora (students of K1), Boris
-- (in no course); fak-b has Lea (administrator), Petra (teacher) and Tomo (student of K3).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- One post as p_actor: the number told, or the error.
CREATE FUNCTION pg_temp.post(p_actor text, p_args text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT recipient_count::text FROM institution.post_institution_announcement(%s)', p_args))
$$;
-- The caller's own list: title per row, newest first; '-' for none.
CREATE FUNCTION pg_temp.inbox(p_actor text, p_before text DEFAULT 'NULL') RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(l.title, ' ; ' ORDER BY l.created_at DESC, l.id DESC), '-')
      FROM institution.list_institution_announcement_notifications(%s) l $q$, p_before))
$$;

-- 1. Privileges.
SELECT ok(p.prosecdef AND 'search_path=""' = ANY(p.proconfig), f || ': definer with an empty path')
  FROM unnest(ARRAY['institution.post_institution_announcement(text,integer,uuid,text,text)',
                    'institution.list_institution_announcement_notifications(uuid)']) f
  JOIN pg_proc p ON p.oid = to_regprocedure(f);
SELECT ok(has_function_privilege('ductus_app', f, 'EXECUTE') AND NOT has_function_privilege('public', f, 'EXECUTE'),
  'only the web role calls ' || f)
  FROM unnest(ARRAY['institution.post_institution_announcement(text,integer,uuid,text,text)',
                    'institution.list_institution_announcement_notifications(uuid)']) f;
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM unnest(ARRAY['ductus_worker', 'ductus_evidence', 'ductus_auth', 'public']) r
  CROSS JOIN unnest(ARRAY['institution.post_institution_announcement(text,integer,uuid,text,text)',
                          'institution.list_institution_announcement_notifications(uuid)']) f;
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot call ' || f)
  FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_evidence', 'public']) r
  CROSS JOIN unnest(ARRAY['institution.institution_announcement_audience(text,integer,uuid)',
                          'institution.institution_announcement_daily_limit()']) f;
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner) = 'ductus_identity'
          AND NOT has_table_privilege('ductus_app', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
  'institution_announcement: forced RLS, owned by the identity owner, no privilege for the web role')
  FROM pg_class c WHERE c.oid = 'institution.institution_announcement'::regclass;
SELECT is((institution.notification_kind_order())[23], 'institution_announcement',
  'the new kind ends the order, after deadline_request_decided (20261223640000)');
SELECT is(institution.institution_announcement_daily_limit(), 5, 'at most 5 a day per institution');
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM institution.institution_announcement'),
  '42501: permission denied for table institution_announcement', 'the web role reads no row directly');

-- 2. Who: only a confirmed administrator of the session's institution.
SELECT is(pg_temp.post(c.actor, $$'teachers', NULL, NULL, 'Naslov', 'Tekst.'$$), c.result,
  format('%s posts: %s', c.actor, c.result))
FROM (VALUES
  ('vesna', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'),
  ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated'),
  ('expired', 'ZD401: not authenticated'), ('unknown', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.post(c.actor, format($$'course', NULL, %s, 'Naslov', 'Tekst.'$$, c.course)), c.result, c.what)
FROM (VALUES
  ('lea', '{k1}', 'ZD404: not found', 'another institution''s course is not there for its administrator'),
  ('iva', '{k3}', 'ZD404: not found', 'nor the other way round'),
  ('iva', '{nobody}', 'ZD404: not found', 'an unknown course'),
  ('iva', 'NULL', 'ZD404: not found', 'a course audience without a course'),
  ('vesna', '{k3}', 'ZD403: forbidden', 'the role is checked before the course')
) AS c (actor, course, result, what);

-- 3. Validation: nothing is written.
SELECT is(pg_temp.post('iva', x.args), 'ZD422: invalid input', x.what)
FROM (VALUES
  ($$'everyone', NULL, NULL, 'Naslov', 'Tekst.'$$, 'an unknown audience'),
  ($$NULL, NULL, NULL, 'Naslov', 'Tekst.'$$, 'no audience'),
  ($$'study_year', NULL, NULL, 'Naslov', 'Tekst.'$$, 'a year audience without a year'),
  ($$'study_year', 0, NULL, 'Naslov', 'Tekst.'$$, 'year 0'),
  ($$'study_year', 9, NULL, 'Naslov', 'Tekst.'$$, 'year 9'),
  ($$'teachers', 2, NULL, 'Naslov', 'Tekst.'$$, 'a year with another audience'),
  ($$'students', NULL, {k1}, 'Naslov', 'Tekst.'$$, 'a course with another audience'),
  ($$'teachers', NULL, NULL, '', 'Tekst.'$$, 'an empty title'),
  ($$'teachers', NULL, NULL, NULL, 'Tekst.'$$, 'no title'),
  ($$'teachers', NULL, NULL, '   ', 'Tekst.'$$, 'a title of white space'),
  ($$'teachers', NULL, NULL, E'Prvi\nredak', 'Tekst.'$$, 'a title with a line break'),
  ($$'teachers', NULL, NULL, repeat('n', 121), 'Tekst.'$$, 'a title of 121 characters'),
  ($$'teachers', NULL, NULL, 'Naslov', ''$$, 'an empty text'),
  ($$'teachers', NULL, NULL, 'Naslov', NULL$$, 'no text'),
  ($$'teachers', NULL, NULL, 'Naslov', repeat('t', 4001)$$, 'a text of 4001 characters'),
  ($$'teachers', NULL, NULL, 'Naslov', E'Tekst​.'$$, 'a text with an invisible character'),
  ($$'study_year', 3, NULL, 'Naslov', 'Tekst.'$$, 'a year nobody is in: an empty audience')
) AS x (args, what);
-- The author is never told: Iva alone in K2 makes K2's audience empty.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('iva'), 'student');
SELECT is(pg_temp.post('iva', $$'course', NULL, {k2}, 'Naslov', 'Tekst.'$$), 'ZD422: invalid input',
  'the author alone is an empty audience');
SELECT is((SELECT count(*)::int FROM institution.institution_announcement), 0, 'no refusal wrote an announcement');
SELECT is((SELECT count(*)::int FROM institution.notification WHERE kind = 'institution_announcement'), 0,
  'nor a notification');

-- 4. The audiences, from membership only.
INSERT INTO identity.student_study_status (user_id, institution_id, source, study_level, year_of_study, program_years)
VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), 'aai', 'undergraduate', 2, 3),
       -- Boris has a year but no course: not a student by membership.
       (pg_temp.id('boris'), pg_temp.id('fak_a'), 'aai', 'undergraduate', 2, 3);
SELECT is(pg_temp.post('iva', $$'teachers', NULL, NULL, 'Nastavnicima', 'Sjednica vijeća u petak.'$$), '2',
  'teachers: Vesna and Marko; Nina is not confirmed, Petra is of fak-b');
SELECT is(pg_temp.post('iva', $$'students', NULL, NULL, 'Studentima', E'Upisi počinju.\nVidimo se.'$$), '2',
  'students: Ana and Dora; Boris is in no course, Tomo is of fak-b, Iva is the author');
SELECT is(pg_temp.post('iva', $$'course', NULL, {k1}, 'Kolegiju K1', 'Promjena dvorane.'$$), '2',
  'a course: its open students');
SELECT is(pg_temp.post('iva', $$'study_year', 2, NULL, 'Drugoj godini', 'Izborni kolegiji.'$$), '1',
  'a year: Ana alone (Boris has the year but no membership)');
SELECT is(pg_temp.ask('iva', $$
  SELECT array_to_string(recipient_ids, ',') FROM institution.post_institution_announcement('teachers', NULL, NULL, 'Peta', 'Peta obavijest.') $$),
  array_to_string(ARRAY(SELECT unnest(ARRAY[pg_temp.id('vesna'), pg_temp.id('marko')]) ORDER BY 1), ','),
  'the accounts told come back for the server''s e-mail, in order');
SELECT bag_eq(
  $$ SELECT p.name, a.title FROM institution.notification n
       JOIN institution.institution_announcement a ON a.id = n.target_id
       JOIN person p ON p.id = n.recipient_id
      WHERE n.kind = 'institution_announcement' AND n.event_key = 'institution_announcement:' || a.id $$,
  $$ VALUES ('vesna', 'Nastavnicima'), ('marko', 'Nastavnicima'), ('ana', 'Studentima'), ('dora', 'Studentima'),
            ('ana', 'Kolegiju K1'), ('dora', 'Kolegiju K1'), ('ana', 'Drugoj godini'),
            ('vesna', 'Peta'), ('marko', 'Peta') $$,
  'one notification per account told, keyed by the announcement');

-- 5. The bound: 5 in 24 hours per institution; another institution has its own.
SELECT is(pg_temp.post('iva', $$'teachers', NULL, NULL, 'Šesta', 'Šesta obavijest.'$$), 'ZD422: invalid input',
  'the sixth in 24 hours is refused');
SELECT is((SELECT count(*)::int FROM institution.institution_announcement), 5, 'the refusal wrote nothing');
SELECT is(pg_temp.post('lea', $$'students', NULL, NULL, 'Fakultet B', 'Obavijest fakulteta B.'$$), '1',
  'fak-b still posts: Tomo');

-- 6. The recipient's own list: title and text, newest first; another's cursor is ZD403.
SELECT is(pg_temp.inbox('ana'), 'Drugoj godini ; Kolegiju K1 ; Studentima', 'Ana reads her three');
SELECT is(pg_temp.inbox('vesna'), 'Peta ; Nastavnicima', 'Vesna reads the two to teachers');
SELECT is(pg_temp.inbox('tomo'), 'Fakultet B', 'Tomo reads only his institution''s');
SELECT is(pg_temp.inbox('boris'), '-', 'Boris was told nothing');
SELECT is(pg_temp.inbox('iva'), '-', 'the author was told nothing');
SELECT is(pg_temp.inbox('lea'), '-', 'another institution''s administrator reads nothing of fak-a');
SELECT is(pg_temp.ask('ana', $$ SELECT body FROM institution.list_institution_announcement_notifications(NULL)
                                 WHERE title = 'Studentima' $$),
  E'Upisi počinju.\nVidimo se.', 'the text comes with its line break');
SELECT is(pg_temp.inbox('ana', quote_literal((SELECT n.id FROM institution.notification n
  JOIN institution.institution_announcement a ON a.id = n.target_id
  WHERE n.recipient_id = pg_temp.id('ana') AND a.title = 'Kolegiju K1')::text)),
  'Studentima', 'a cursor continues after it');
SELECT is(pg_temp.inbox('dora', quote_literal((SELECT n.id FROM institution.notification n
  JOIN institution.institution_announcement a ON a.id = n.target_id
  WHERE n.recipient_id = pg_temp.id('ana') AND a.title = 'Kolegiju K1')::text)),
  'ZD403: forbidden', 'another''s cursor is refused');
SELECT is(pg_temp.inbox('anon'), 'ZD401: not authenticated', 'no session, no list');
-- The recipient may archive it and mark it read: the existing inbox applies.
SELECT is(pg_temp.ask('ana', format('SELECT institution.archive_notification(%L)::text',
  (SELECT n.id FROM institution.notification n WHERE n.recipient_id = pg_temp.id('ana')
      AND n.kind = 'institution_announcement' ORDER BY n.created_at LIMIT 1))), '',
  'the recipient archives it');
SELECT is(pg_temp.ask('dora', format('SELECT institution.archive_notification(%L)::text',
  (SELECT n.id FROM institution.notification n WHERE n.recipient_id = pg_temp.id('ana')
      AND n.kind = 'institution_announcement' ORDER BY n.created_at LIMIT 1))), 'ZD403: forbidden',
  'nobody else archives it');

-- 7. The administrator's log: the sending and the number told, of the own institution only.
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(concat_ws('|', actor_role, recipient_count, course_id = {k1}),
                                        ' ; ' ORDER BY recipient_count, course_id NULLS FIRST)
                                  FROM app.admin_action_log() WHERE action = 'institution_announcement_sent' $$),
  'institution_admin|1 ; institution_admin|2 ; institution_admin|2 ; institution_admin|2 ; institution_admin|2|t',
  'five lines for fak-a, each with the number told, the course of a course audience');
SELECT is(pg_temp.ask('lea', $$ SELECT string_agg(recipient_count::text, ',')
                                  FROM app.admin_action_log() WHERE action = 'institution_announcement_sent' $$),
  '1', 'fak-b reads only its own');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.admin_action_log()
                                 WHERE recipient_count IS NOT NULL AND action <> 'institution_announcement_sent' $$),
  '0', 'no other source has a count of recipients');

-- 8. Append-only.
SELECT throws_ok($$ UPDATE institution.institution_announcement SET title = 'Drugo' $$, NULL, NULL,
  'an announcement cannot be changed');
SELECT throws_ok($$ DELETE FROM institution.institution_announcement $$, NULL, NULL,
  'nor removed');

SELECT * FROM finish();
ROLLBACK;
