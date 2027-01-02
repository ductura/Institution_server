-- ARH-E7 (20261226450000_comment_bank_sharing.sql): an entry of the comment
-- bank shared with one course. Off by default; the other open teachers of the
-- course read and use it, only the owner changes, shares or removes it. A
-- former co-teacher, a teacher of another course or institution, a student, an
-- administrator and an anonymous caller never see one. The count of uses is
-- personal: a co-teacher's use never moves the owner's.
-- Every person, course and text is invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

CREATE FUNCTION pg_temp.list(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT coalesce(string_agg(body || ':' || mine::text, ',' ORDER BY body COLLATE "C"), '-')
                                     FROM collaboration.list_comment_bank() $q$)
$$;
CREATE FUNCTION pg_temp.usage(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT coalesce(string_agg(l.body || ':' || u.uses::text, ',' ORDER BY l.body COLLATE "C"), '-')
                                     FROM collaboration.list_comment_bank_usage() u
                                     JOIN collaboration.list_comment_bank() l USING (template_id) $q$)
$$;
CREATE FUNCTION pg_temp.own(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT (SELECT count(*) FROM collaboration.list_comment_templates()) || '|'
                                      || (SELECT count(*) FROM collaboration.list_comment_template_usage()) $q$)
$$;
CREATE FUNCTION pg_temp.use(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT uses::text FROM collaboration.record_comment_template_use({shared}) $q$)
$$;
CREATE FUNCTION pg_temp.share(p_actor text, p_course text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    $q$ SELECT collaboration.update_comment_template({shared}, 'Zajednički.', 'sugg', NULL, 'content', %s)::text $q$,
    p_course))
$$;

-- marko becomes the second teacher of k1.
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), 'teacher');

-- 1. Private unless the owner says otherwise.
SELECT ok(pg_temp.ask('vesna', $$ SELECT template_id::text
  FROM collaboration.create_comment_template('Privatni.', 'q', NULL, NULL) $$) ~ '^[0-9a-f-]{36}$',
  'the form without a course makes an entry');
SELECT ok(pg_temp.ask('vesna', $$ SELECT template_id::text
  FROM collaboration.create_comment_template('Privatni 2.', 'q', NULL, NULL, NULL) $$) ~ '^[0-9a-f-]{36}$',
  'the form with a null course makes an entry');
SELECT ok(pg_temp.ask('vesna', $$ SELECT template_id::text
  FROM collaboration.create_comment_template('Zajednički.', 'sugg', 'Oznaka', 'content', {k1}) $$) ~ '^[0-9a-f-]{36}$',
  'the form with a course makes a shared entry');
CREATE TEMP TABLE shared_one AS SELECT id FROM collaboration.comment_template WHERE body = 'Zajednički.';
INSERT INTO ref SELECT 'shared', id::text FROM shared_one;
SELECT is((SELECT string_agg(coalesce(shared_course_id::text, '-'), ',' ORDER BY body COLLATE "C")
             FROM collaboration.comment_template), '-,-,' || pg_temp.id('k1')::text, 'only the third one has a course');

-- 2. Who sees it.
SELECT is(pg_temp.list('vesna'), 'Privatni 2.:true,Privatni.:true,Zajednički.:true', 'the owner sees every own entry');
SELECT is(pg_temp.list('marko'), 'Zajednički.:false', 'the co-teacher sees the shared entry alone');
SELECT is(pg_temp.ask('marko', $$ SELECT concat_ws('|', kind, body, label, category, shared_course_id::text, mine::text)
                                    FROM collaboration.list_comment_bank() $$),
  'sugg|Zajednički.|Oznaka|content|' || pg_temp.id('k1')::text || '|false', 'with its type, label, category and course');
SELECT is((SELECT pg_get_function_result('collaboration.list_comment_bank()'::regprocedure)),
  'TABLE(template_id uuid, kind text, body text, created_at timestamp with time zone, label text, category text, '
  || 'shared_course_id uuid, mine boolean)', 'the list has no column that says whose an entry is');
SELECT is(pg_temp.list(a.actor), '-', format('%s sees nothing', a.actor))
  FROM (VALUES ('petra'), ('ana'), ('dora'), ('boris'), ('tomo'), ('iva'), ('lea'), ('nina')) AS a (actor);
SELECT is(pg_temp.list('anon'), 'ZD401: not authenticated', 'an anonymous caller is refused');

-- The forms a client without sharing reads stay as they were: own entries, no new column.
SELECT is((SELECT pg_get_function_result('collaboration.list_comment_templates()'::regprocedure)),
  'TABLE(template_id uuid, kind text, body text, created_at timestamp with time zone, label text, category text)',
  'the earlier list has no new column');
SELECT is(pg_temp.own(a.actor), a.expected, format('the earlier list and counts, %s: own entries alone', a.actor))
  FROM (VALUES ('vesna', '3|3'), ('marko', '0|0'), ('petra', '0|0'), ('ana', '0|0')) AS a (actor, expected);

-- Own entries come first.
SELECT ok(pg_temp.ask('marko', $$ SELECT template_id::text
  FROM collaboration.create_comment_template('Markov.', 'q', NULL, NULL) $$) ~ '^[0-9a-f-]{36}$', 'marko adds an entry');
SELECT is(pg_temp.ask('marko', $$ SELECT string_agg(body, ',') FROM collaboration.list_comment_bank() $$),
  'Markov.,Zajednički.', 'own entries before the shared ones');
SELECT is(pg_temp.list('vesna'), 'Privatni 2.:true,Privatni.:true,Zajednički.:true',
  'a private entry of a co-teacher stays private');

-- 3. Only a course the caller teaches now.
SELECT is(pg_temp.ask('vesna', format($$ SELECT template_id::text
    FROM collaboration.create_comment_template('Tuđi.', 'q', NULL, NULL, %s) $$, c.course)),
  'ZD404: not found', format('create refuses the course %s', c.course))
  FROM (VALUES ('{k2}'), ('{k3}'), ('{nobody}')) AS c (course);
SELECT is(pg_temp.share('vesna', c.course), 'ZD404: not found', format('update refuses the course %s', c.course))
  FROM (VALUES ('{k2}'), ('{k3}'), ('{nobody}')) AS c (course);
SELECT is((SELECT count(*)::int FROM collaboration.comment_template WHERE body = 'Tuđi.'), 0, 'a refused create leaves no row');
SELECT is(pg_temp.ask(a.actor, $$ SELECT template_id::text
    FROM collaboration.create_comment_template('Tuđi.', 'q', NULL, NULL, {k1}) $$),
  a.expected, format('create with a course, %s', a.actor))
  FROM (VALUES ('ana', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'), ('petra', 'ZD404: not found'),
               ('anon', 'ZD401: not authenticated')) AS a (actor, expected);

-- 4. Only the owner changes, shares or removes; anyone else gets the refusal of an entry that is not there.
SELECT is(pg_temp.share(a.actor, c.course), 'ZD403: forbidden', format('%s cannot set the course %s', a.actor, c.course))
  FROM (VALUES ('marko'), ('petra'), ('ana'), ('tomo'), ('iva')) AS a (actor),
       (VALUES ('NULL'), ('{k1}'), ('{nobody}')) AS c (course);
SELECT is(pg_temp.share('anon', 'NULL'), 'ZD401: not authenticated', 'an anonymous caller cannot set the course');
SELECT is(pg_temp.ask(a.actor, q.sql), 'ZD403: forbidden', format('%s cannot %s', a.actor, q.what))
  FROM (VALUES ('marko'), ('petra'), ('ana'), ('iva')) AS a (actor),
       (VALUES ('change the text', $$ SELECT collaboration.update_comment_template({shared}, 'X', 'q', NULL, NULL)::text $$),
               ('remove it', $$ SELECT collaboration.delete_comment_template({shared})::text $$)) AS q (what, sql);
SELECT is(pg_temp.ask('marko', $$ SELECT collaboration.update_comment_template({nobody}, 'X', 'q', NULL, NULL, NULL)::text $$),
  'ZD403: forbidden', 'the same refusal for an entry that is not there');
SELECT is(pg_temp.list('marko'), 'Markov.:true,Zajednički.:false', 'the refused calls changed nothing');

-- 5. The form without the course leaves the sharing alone; null clears it.
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.update_comment_template({shared}, 'Zajednički 2.', 'q', NULL, NULL)::text $$),
  '', 'the owner changes the text with the earlier form');
SELECT is(pg_temp.list('marko'), 'Markov.:true,Zajednički 2.:false', 'and the co-teacher still sees it, changed');
SELECT is(pg_temp.share('vesna', 'NULL'), '', 'the owner clears the course');
SELECT is(pg_temp.list('marko'), 'Markov.:true', 'and the co-teacher no longer sees it');
SELECT is(pg_temp.use('marko'), 'ZD403: forbidden', 'nor uses it');
SELECT is(pg_temp.share('vesna', '{k1}'), '', 'the owner shares it again');

-- 6. The count is personal.
SELECT is(pg_temp.use('vesna'), '1', 'the owner uses it');
SELECT is(pg_temp.use('marko'), '1', 'the co-teacher starts from one');
SELECT is(pg_temp.use('marko'), '2', 'and counts on');
SELECT is(pg_temp.usage('vesna'), 'Privatni 2.:0,Privatni.:0,Zajednički.:1', 'the owner''s count did not move');
SELECT is(pg_temp.usage('marko'), 'Markov.:0,Zajednički.:2', 'the co-teacher sees the own count');
SELECT is(pg_temp.own('marko'), '1|1', 'a use of a shared entry does not bring it into the earlier list or counts');
SELECT is(pg_temp.ask('marko', $$ SELECT (last_used_minute = date_trunc('minute', last_used_minute, 'UTC'))::text
    FROM collaboration.record_comment_template_use({shared}) $$), 'true', 'the time is cut to the minute');
SELECT is((SELECT string_agg(user_id::text || ':' || use_count, ',') FROM collaboration.comment_template_use),
  pg_temp.id('marko')::text || ':3', 'one row, for the co-teacher');
UPDATE collaboration.comment_template_use SET use_count = 2147483647;
SELECT is(pg_temp.use('marko'), '2147483647', 'the count stops at the largest integer');
UPDATE collaboration.comment_template_use SET use_count = 3;
SELECT is(pg_temp.use(a.actor), a.expected, format('use, %s', a.actor))
  FROM (VALUES ('petra', 'ZD403: forbidden'), ('ana', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
               ('iva', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'), ('anon', 'ZD401: not authenticated'))
       AS a (actor, expected);
SELECT is(pg_temp.usage(a.actor), '-', format('%s has no counts', a.actor)) FROM (VALUES ('petra'), ('ana'), ('iva')) AS a (actor);

-- 7. The limit counts own entries alone.
INSERT INTO collaboration.comment_template (institution_id, author_id, kind, body, shared_course_id)
SELECT pg_temp.id('fak_a'), pg_temp.id('vesna'), 'q', 'Puno ' || n, pg_temp.id('k1') FROM generate_series(1, 197) AS n;
SELECT is(pg_temp.ask('vesna', $$ SELECT template_id::text
    FROM collaboration.create_comment_template('Previše.', 'q', NULL, NULL, {k1}) $$),
  'ZD422: invalid input', 'the owner of 200 entries adds no more');
SELECT ok(pg_temp.ask('marko', $$ SELECT template_id::text
  FROM collaboration.create_comment_template('Markov 2.', 'q', NULL, NULL, {k1}) $$) ~ '^[0-9a-f-]{36}$',
  'a co-teacher who sees 198 shared entries still adds own ones');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*)::text FROM collaboration.list_comment_bank() $$), '200',
  'and the list has them all');
DELETE FROM collaboration.comment_template WHERE body LIKE 'Puno %' OR body = 'Markov 2.';

-- 8. Either one leaves the course.
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('marko');
SELECT is(pg_temp.list('marko'), 'Markov.:true', 'a former co-teacher no longer sees it');
SELECT is(pg_temp.usage('marko'), 'Markov.:0', 'nor its count');
SELECT is(pg_temp.use('marko'), 'ZD403: forbidden', 'nor uses it');
SELECT is(pg_temp.list('vesna'), 'Privatni 2.:true,Privatni.:true,Zajednički.:true', 'the owner keeps it');
UPDATE institution.course_member SET member_to = NULL
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('marko');
SELECT is(pg_temp.usage('marko'), 'Markov.:0,Zajednički.:3', 'back on the course, the co-teacher sees it and the own count');
UPDATE institution.course_member SET member_to = now()
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna');
SELECT is(pg_temp.list('marko'), 'Markov.:true', 'once the owner leaves the course nobody else sees it');
SELECT is(pg_temp.use('marko'), 'ZD403: forbidden', 'nor uses it');
SELECT is(pg_temp.share('vesna', '{k1}'), 'ZD404: not found', 'the owner cannot share with a course left behind');
SELECT is(pg_temp.share('vesna', 'NULL'), '', 'but can still clear it');
UPDATE institution.course_member SET member_to = NULL
 WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna');

-- 9. Own and shared entries together are at most 200, own ones first.
SAVEPOINT full_bank;
SELECT is(pg_temp.share('vesna', '{k1}'), '', 'shared again');
INSERT INTO collaboration.comment_template (institution_id, author_id, kind, body, created_at)
SELECT pg_temp.id('fak_a'), pg_temp.id('marko'), 'q', 'M' || n, now() + interval '1 day' FROM generate_series(1, 198) AS n;
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) || ':' || count(*) FILTER (WHERE mine)
                                    FROM collaboration.list_comment_bank() $$), '200:199', 'room for one shared entry');
INSERT INTO collaboration.comment_template (institution_id, author_id, kind, body)
VALUES (pg_temp.id('fak_a'), pg_temp.id('marko'), 'q', 'M199');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) || ':' || count(*) FILTER (WHERE mine)
                                    FROM collaboration.list_comment_bank() $$), '200:200', 'no own entry is left out');
SELECT is(pg_temp.ask('marko', $$ SELECT count(*) || ':' || count(l.template_id)
                                    FROM collaboration.list_comment_bank_usage() u
                                    LEFT JOIN collaboration.list_comment_bank() l USING (template_id) $$),
  '200:200', 'the counts are of the same entries');
SELECT is(pg_temp.use('marko'), '4', 'a shared entry left out can still be used by its id');
ROLLBACK TO SAVEPOINT full_bank;

-- 10. The table and the helpers are closed; removing the entry removes the counts.
SELECT is((SELECT relrowsecurity::text || relforcerowsecurity::text || ':' || pg_get_userbyid(relowner)
             FROM pg_class WHERE oid = 'collaboration.comment_template_use'::regclass),
  'truetrue:ductus_identity', 'forced RLS on the table of uses');
SELECT is((SELECT string_agg(policyname || ':' || cmd || ':' || roles::text, ',') FROM pg_policies
            WHERE schemaname = 'collaboration' AND tablename = 'comment_template_use'),
  'comment_template_use_owner:ALL:{ductus_identity}', 'one policy, for the owner role');
SELECT is((SELECT string_agg(r.rolname || ':' || p.privilege, ',' ORDER BY r.rolname, p.privilege)
             FROM pg_roles r CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p (privilege)
            WHERE NOT r.rolsuper AND r.rolname !~ '^pg_' AND r.rolname <> 'ductus_identity'
              AND has_table_privilege(r.oid, 'collaboration.comment_template_use', p.privilege)),
  NULL, 'no other role holds a privilege on the table of uses');
SELECT is(substr(pg_temp.ask('marko', q), 1, 5), '42501', 'no direct access: ' || q)
  FROM (VALUES ('SELECT count(*)::text FROM collaboration.comment_template_use'),
               ('INSERT INTO collaboration.comment_template_use DEFAULT VALUES RETURNING ''x'''),
               ('UPDATE collaboration.comment_template_use SET use_count = 9 RETURNING ''x'''),
               ('DELETE FROM collaboration.comment_template_use RETURNING ''x'''),
               ('SELECT collaboration.comment_template_is_shared({vesna}, {k1})::text'),
               ('SELECT count(*)::text FROM collaboration.visible_comment_templates({vesna}, {fak_a})'),
               ('SELECT collaboration.check_comment_template_course({k1})::text')) AS t (q);
SELECT is(pg_temp.ask('vesna', $$ SELECT collaboration.delete_comment_template({shared})::text $$), '', 'the owner removes it');
SELECT is((SELECT count(*)::int FROM collaboration.comment_template_use), 0, 'and the counts go with it');

SELECT * FROM finish();
ROLLBACK;
