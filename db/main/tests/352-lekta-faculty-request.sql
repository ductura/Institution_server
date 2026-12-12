-- SRV-LEKTA-ZAHTJEV-USTANOVE (20261223340000_lekta_faculty_request.sql):
-- Lekta's waiting list, "ask for your faculty". Any signed-in account sends a
-- faculty name and an optional study name, at most three a UTC day; the
-- request holds no account, institution or e-mail address. Only the
-- application administrator reads the list; a student, a teacher, an
-- institution administrator and an anonymous caller never do.
-- Every person, faculty and study is invented (fixtures/institution.inc).
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT plan(47);

-- Requests other tests committed to this database (a request names no account, so the list
-- is global) are out of this transaction's way; the ROLLBACK at the end brings them back.
DELETE FROM institution.lekta_faculty_request;
DELETE FROM institution.lekta_faculty_request_quota;

CREATE FUNCTION pg_temp.send(p_actor text, p_faculty text, p_study text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(nullif(pg_temp.ask(p_actor, format('SELECT institution.submit_lekta_faculty_request(%L, %L)::text',
                                               p_faculty, p_study)), ''), 'sent')
$$;
CREATE FUNCTION pg_temp.list(p_actor text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, $q$ SELECT coalesce(string_agg(faculty_name || '|' || coalesce(study_name, '-') || '|'
                                       || request_count, ',' ORDER BY request_count DESC, lower(faculty_name), lower(coalesce(study_name, ''))), '-')
                                     FROM institution.lekta_faculty_requests() $q$)
$$;

-- 1. Any signed-in account sends a request; the account is not kept with it.
SELECT is(pg_temp.send(actor, faculty, study), 'sent', description)
FROM (VALUES ('ana', 'Izmišljeni fakultet A', 'Izmišljeni studij'),
             ('vesna', 'Izmišljeni fakultet A', NULL),
             ('tomo', 'Izmišljeni fakultet B', 'Izmišljeni studij'),
             ('nina', '  izmišljeni   FAKULTET a ', NULL)) AS cases(actor, faculty, study)
CROSS JOIN LATERAL (SELECT actor || ' sends a request' AS description) d;
SELECT is(pg_temp.send('anon', 'Izmišljeni fakultet A', NULL), 'ZD401: not authenticated', 'anonymous cannot send');
SELECT is(pg_temp.send('closed', 'Izmišljeni fakultet A', NULL), 'ZD401: not authenticated', 'a closed session cannot send');
SELECT is((SELECT count(*)::int FROM institution.lekta_faculty_request), 4, 'four requests are kept');
SELECT is((SELECT faculty_name FROM institution.lekta_faculty_request ORDER BY id DESC LIMIT 1),
  'izmišljeni FAKULTET a', 'white space is trimmed and runs of it are one space');
SELECT is((SELECT string_agg(column_name::text, ',' ORDER BY ordinal_position) FROM information_schema.columns
            WHERE table_schema = 'institution' AND table_name = 'lekta_faculty_request'),
  'id,faculty_name,study_name,requested_on', 'a request has no column for an account, an institution or an e-mail address');
SELECT is((SELECT count(*)::int FROM institution.lekta_faculty_request
            WHERE requested_on = (statement_timestamp() AT TIME ZONE 'UTC')::date), 4, 'a request keeps only the UTC day');
SELECT is((SELECT string_agg(column_name::text, ',' ORDER BY ordinal_position) FROM information_schema.columns
            WHERE table_schema = 'institution' AND table_name = 'lekta_faculty_request_quota'),
  'user_id,institution_id,day,sent', 'the quota has no column that points at a request');
SELECT is((SELECT count(*)::int FROM pg_constraint
            WHERE conrelid = 'institution.lekta_faculty_request_quota'::regclass AND contype = 'f'), 0,
  'a count never holds back the removal of an account');

-- 2. Invalid input is refused and does not count against the limit.
SELECT is(pg_temp.send('boris', faculty, study), 'ZD422: invalid input', description)
FROM (VALUES (NULL, NULL, 'a missing faculty is refused'),
             ('', NULL, 'an empty faculty is refused'),
             (E'   ', NULL, 'a faculty of only white space is refused'),
             (repeat('a', 161), NULL, 'a faculty above 160 characters is refused'),
             ('student@fak.example', NULL, 'an e-mail address as the faculty is refused'),
             (E'Fakultet\nRed', NULL, 'a line feed is refused'),
             (E'Fakultet\tA', NULL, 'a tab is refused'),
             (E'Fakultet‮A', NULL, 'a bidirectional formatting character is refused'),
             (E'Fakultet​A', NULL, 'a zero-width character is refused'),
             ('Izmišljeni fakultet', '', 'an empty study is refused'),
             ('Izmišljeni fakultet', '   ', 'a study of only white space is refused'),
             ('Izmišljeni fakultet', 'ime@studij.example', 'an e-mail address as the study is refused'),
             ('Izmišljeni fakultet', repeat('s', 161), 'a study above 160 characters is refused')) AS cases(faculty, study, description);
SELECT is(pg_temp.send('boris', repeat('ž', 160), repeat('š', 160)), 'sent', 'names of exactly 160 characters are kept');
SELECT is((SELECT sent::int FROM institution.lekta_faculty_request_quota WHERE user_id = pg_temp.id('boris')), 1,
  'the refused requests did not count');

-- 3. At most three requests of one account on one UTC day.
SELECT is(pg_temp.send('boris', 'Izmišljeni fakultet C', NULL), 'sent', 'the second request of the day is kept');
SELECT is(pg_temp.send('boris', 'Izmišljeni fakultet C', NULL), 'sent', 'the third request of the day is kept');
SELECT is(pg_temp.send('boris', 'Izmišljeni fakultet C', NULL), 'ZD429: too many requests', 'the fourth request of the day is refused');
SELECT is(pg_temp.send('boris', 'Izmišljeni fakultet D', NULL), 'ZD429: too many requests', 'another name does not open the limit');
SELECT is(pg_temp.send('dora', 'Izmišljeni fakultet C', NULL), 'sent', 'the limit is per account');
UPDATE institution.lekta_faculty_request_quota SET day = day - 1 WHERE user_id = pg_temp.id('boris');
SELECT is(pg_temp.send('boris', 'Izmišljeni fakultet C', NULL), 'sent', 'the next day there is room again');
SELECT is((SELECT count(*)::int FROM institution.lekta_faculty_request_quota
            WHERE day < (statement_timestamp() AT TIME ZONE 'UTC')::date), 0, 'the counts of earlier days are removed');

-- 4. Only the application administrator reads the list, grouped by name.
SELECT is(pg_temp.list(actor), expected, description)
FROM (VALUES ('nina', 'ZD403: forbidden', 'before the row, Nina is refused'),
             ('iva', 'ZD403: forbidden', 'an institution administrator is refused'),
             ('lea', 'ZD403: forbidden', 'the administrator of another institution is refused'),
             ('vesna', 'ZD403: forbidden', 'a teacher is refused'),
             ('ana', 'ZD403: forbidden', 'a student is refused'),
             ('anon', 'ZD401: not authenticated', 'anonymous is refused')) AS cases(actor, expected, description);
INSERT INTO identity.app_admin (user_id, institution_id) VALUES (pg_temp.id('nina'), pg_temp.id('fak_a'));
SELECT is(pg_temp.list('nina'),
  'Izmišljeni fakultet C|-|4,izmišljeni FAKULTET a|-|2,Izmišljeni fakultet A|Izmišljeni studij|1,'
  || 'Izmišljeni fakultet B|Izmišljeni studij|1,' || repeat('ž', 160) || '|' || repeat('š', 160) || '|1',
  'the application administrator reads the list, grouped regardless of letter case, the latest spelling shown');
SELECT is(pg_temp.ask('nina', $$ SELECT first_requested_on::text || '/' || last_requested_on::text
                                  FROM institution.lekta_faculty_requests() WHERE request_count = 4 $$),
  ((statement_timestamp() AT TIME ZONE 'UTC')::date)::text || '/' || ((statement_timestamp() AT TIME ZONE 'UTC')::date)::text,
  'each group has its first and last day');
SELECT is(pg_temp.list('iva'), 'ZD403: forbidden', 'with the row, the institution administrator is still refused');
UPDATE identity.app_admin SET revoked_at = now() WHERE user_id = pg_temp.id('nina');
SELECT is(pg_temp.list('nina'), 'ZD403: forbidden', 'a revoked application administrator is refused');

-- 5. No direct table access for the application.
SELECT is(substr(pg_temp.ask('ana', $$ SELECT count(*)::text FROM institution.lekta_faculty_request $$), 1, 5),
  '42501', 'the application has no direct read of the requests');
SELECT is(substr(pg_temp.ask('ana', $$ INSERT INTO institution.lekta_faculty_request (faculty_name, requested_on)
                                         VALUES ('x', current_date) RETURNING 'x' $$), 1, 5),
  '42501', 'the application has no direct write of the requests');
SELECT is(substr(pg_temp.ask('ana', $$ DELETE FROM institution.lekta_faculty_request_quota RETURNING 'x' $$), 1, 5),
  '42501', 'the application cannot reset its quota');

SELECT * FROM finish();
ROLLBACK;
