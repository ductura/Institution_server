-- PIL-PRIJAVA-PROBLEMA-SRV (20261222160000_problem_report_context_retention.sql;
-- owner decision 11. 12. 2026.): a problem report carries, besides what the
-- reporter wrote, the reporter's role (from the session, never the request)
-- and the API version of the server; the confirmed administrator reads both,
-- of her own institution only; a report is kept 180 days and then removed
-- with its state trail by the retention role alone. All people, courses and
-- texts are invented (fixtures/institution.inc); Nina mentors Boris here.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/institution.inc
SELECT no_plan();

-- 1. Catalogue.
SELECT is(identity.problem_report_retention(), interval '180 days', 'a report is kept 180 days');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute ' || f
     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
             AND rolname <> 'ductus_identity' UNION ALL SELECT 'public') AS r
     CROSS JOIN unnest(ARRAY['identity.problem_report_reporter_role()',
       'identity.problem_report_retention()', 'identity.problem_report_status_event_guard()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE') $$,
  'the role, retention and trail helpers are the owner''s alone');
SELECT is_empty(
  $$ SELECT r.rolname || ' may execute the purge'
     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
             AND rolname NOT IN ('ductus_identity', 'ductus_retention') UNION ALL SELECT 'public') AS r
     WHERE has_function_privilege(r.rolname, 'identity.purge_problem_reports(timestamptz)', 'EXECUTE') $$,
  'only the retention role (and the owner) execute the purge');
SELECT ok(has_function_privilege('ductus_retention', 'identity.purge_problem_reports(timestamptz)', 'EXECUTE'),
  'the retention role executes the purge');
SELECT ok(NOT has_function_privilege('ductus_retention', 'identity.routed_problem_reports()', 'EXECUTE')
          AND NOT has_function_privilege('ductus_retention',
                'identity.submit_problem_report(text,text,text,text,text,integer,text)', 'EXECUTE'),
  'the retention role neither reads nor sends reports');
SELECT ok(pg_get_function_result('identity.routed_problem_reports()'::regprocedure)
            ~ 'reporter_role text, api_version text\)$',
  'the read ends with the role and the API version');
SELECT ok(NOT has_schema_privilege('ductus_identity', 'identity', 'CREATE'),
  'after the migration the owner keeps no CREATE on the schema');

-- 2. Helpers.
CREATE FUNCTION pg_temp.report(p_actor text, p_category text, p_text text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format(
    'SELECT identity.submit_problem_report(%L, %L, NULL, ''1.0.0'', ''other'', NULL, NULL)', p_category, p_text))
$$;
-- What the owner stored for a report: role and API version.
CREATE FUNCTION pg_temp.stored(p_name text) RETURNS text
LANGUAGE sql AS $$
  SELECT coalesce(r.reporter_role, '-') || ' ' || coalesce(r.api_version, '-')
    FROM identity.problem_report r WHERE r.reference = (SELECT val FROM ref WHERE name = p_name)
$$;
CREATE FUNCTION pg_temp.api(p_version text) RETURNS void
LANGUAGE sql AS $$ SELECT set_config('app.problem_report_api_version', p_version, true) $$;

-- 3. The role comes from the session's account; the API version from the
-- transaction, NULL without it.
SELECT pg_temp.api('');
INSERT INTO ref VALUES ('boris_before', pg_temp.report('boris', 'technical', 'Izmišljeni opis: ništa se ne učitava.'));
SELECT is(pg_temp.stored('boris_before'), 'other -', 'an account with no position is "other"; no API version without one');

SELECT pg_temp.api('1.288.0');
INSERT INTO institution.mentorship (institution_id, mentor_id, student_id, work_type)
VALUES (pg_temp.id('fak_a'), pg_temp.id('nina'), pg_temp.id('boris'), 'master_thesis');
INSERT INTO ref VALUES
  ('r_iva', pg_temp.report('iva', 'account', 'Izmišljeni opis: uloga se ne vidi.')),
  ('r_vesna', pg_temp.report('vesna', 'technical', 'Izmišljeni opis: gumb ne reagira.')),
  ('r_nina', pg_temp.report('nina', 'technical', 'Izmišljeni opis: mentorstvo se ne otvara.')),
  ('boris_student', pg_temp.report('boris', 'technical', 'Izmišljeni opis: rad se ne otvara.')),
  ('r_ana', pg_temp.report('ana', 'technical', 'Izmišljeni opis: spremanje stoji.')),
  ('ana_k1', pg_temp.ask('ana', $$ SELECT identity.submit_course_problem_report({k1}, 'Izmišljeni opis: K1.',
                                     NULL, '1.0.0', 'other', NULL, NULL) $$)),
  ('r_tomo', pg_temp.report('tomo', 'technical', 'Izmišljeni opis druge ustanove.'));
SELECT ok((SELECT bool_and(val ~ '^PR-[0-9A-F]{10}$') FROM ref
            WHERE name IN ('r_iva', 'r_vesna', 'r_nina', 'boris_student', 'r_ana', 'ana_k1', 'r_tomo')),
  'every report is accepted');
SELECT is(pg_temp.stored(s.name), s.expect, s.what)
FROM (VALUES
  ('r_iva', 'institution_admin 1.288.0', 'the administrator reports as institution_admin'),
  ('r_vesna', 'teacher 1.288.0', 'a confirmed teacher reports as teacher'),
  ('r_nina', 'mentor 1.288.0', 'an unconfirmed teacher with an open mentorship reports as mentor'),
  ('boris_student', 'student 1.288.0', 'a mentored student in no course reports as student'),
  ('r_ana', 'student 1.288.0', 'a student of a course reports as student'),
  ('ana_k1', 'student 1.288.0', 'the course report carries the role and the API version too'),
  ('r_tomo', 'student 1.288.0', 'the student of fak-b likewise')
) AS s (name, expect, what);

SELECT is(pg_temp.ask('iva', 'SELECT identity.appoint_network_engineer({boris})::text'), 'true', 'Iva appoints Boris');
INSERT INTO ref VALUES ('boris_engineer', pg_temp.report('boris', 'technical', 'Izmišljeni opis: mreža.'));
SELECT is(pg_temp.stored('boris_engineer'), 'network_engineer 1.288.0',
  'the network engineer comes before the student');
SELECT is(pg_temp.stored('boris_before'), 'other -', 'a stored role does not follow later positions');

-- 4. The API version is a bare release or nothing; anything else is refused
-- and writes nothing (the role cannot be chosen at all: no argument takes it).
CREATE FUNCTION pg_temp.report_with(p_version text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.api(p_version);
  RETURN pg_temp.report('dora', 'technical', 'Izmišljeni opis.');
END
$$;
SELECT is(pg_temp.report_with(v), 'ZD422: invalid input', format('API version %L is refused', v))
FROM unnest(ARRAY['1.2', '1.2.3+0a1b2c3', '01.2.3', '1.2.3 ', 'x', '12345.0.0']) AS v;
SELECT is((SELECT count(*) FROM identity.problem_report r WHERE r.user_id = pg_temp.id('dora')), 0::bigint,
  'no refused report was written');
SELECT pg_temp.api('');

-- 5. The administrator reads role and API version, of her own institution only.
CREATE FUNCTION pg_temp.context(p_actor text, p_name text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$ SELECT coalesce(reporter_role, '-') || ' ' || coalesce(api_version, '-')
                                         FROM identity.routed_problem_reports() WHERE reference = %L $q$,
                                      (SELECT val FROM ref WHERE name = p_name)))
$$;
SELECT is(pg_temp.context('iva', 'r_ana'), 'student 1.288.0', 'the administrator reads the role and the API version');
SELECT is(pg_temp.context('iva', 'boris_before'), 'other -', 'an older report reads without an API version');
SELECT is(pg_temp.context('lea', 'r_tomo'), 'student 1.288.0', 'the administrator of fak-b reads her own report');
SELECT is(pg_temp.ask('lea', format($q$ SELECT count(*)::text FROM identity.routed_problem_reports()
                                        WHERE reference IN (%s) $q$,
                                     (SELECT string_agg(quote_literal(val), ',') FROM ref
                                       WHERE name IN ('r_iva', 'r_vesna', 'r_nina', 'r_ana', 'boris_before')))),
  '0', 'the administrator of fak-b reads no report of fak-a');
SELECT is(pg_temp.ask('iva', format($q$ SELECT count(*)::text FROM identity.routed_problem_reports()
                                        WHERE reference = %L $q$, (SELECT val FROM ref WHERE name = 'r_tomo'))),
  '0', 'the administrator of fak-a reads no report of fak-b');
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM identity.routed_problem_reports()'), 'ZD403: forbidden',
  'a student reads no reports');
SELECT is(pg_temp.ask('anon', 'SELECT count(*)::text FROM identity.routed_problem_reports()'), 'ZD401: not authenticated',
  'nobody without a session reads them');

-- 6. Retention. Iva marks two reports; then three are moved into the past.
SELECT is(pg_temp.ask('iva', format('SELECT (identity.set_problem_report_status(%L, ''resolved'') IS NOT NULL)::text',
                                    (SELECT val FROM ref WHERE name = n))), 'true', 'Iva resolves ' || n)
FROM unnest(ARRAY['r_iva', 'r_ana']) AS n;
SELECT is(pg_temp.ask_as('ductus_identity', 'anon',
            'WITH x AS (DELETE FROM identity.problem_report_status_event RETURNING 1) SELECT count(*)::text FROM x'),
  'ZD403: append-only row', 'the owner removes no state row of a report within its retention time');
SELECT is(pg_temp.ask_as('ductus_identity', 'anon',
            'WITH x AS (UPDATE identity.problem_report_status_event SET status = status RETURNING 1) SELECT count(*)::text FROM x'),
  'ZD403: append-only row', 'nor changes one');
UPDATE identity.problem_report SET created_at = now() - interval '200 days'
 WHERE reference IN (SELECT val FROM ref WHERE name IN ('r_iva', 'r_tomo'));
UPDATE identity.problem_report SET created_at = now() - interval '170 days'
 WHERE reference = (SELECT val FROM ref WHERE name = 'r_ana');
SELECT is(pg_temp.ask_as('ductus_identity', 'anon',
            'WITH x AS (UPDATE identity.problem_report_status_event SET status = status RETURNING 1) SELECT count(*)::text FROM x'),
  'ZD403: append-only row', 'a state row of an old report is not changed either');
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', 'TRUNCATE identity.problem_report_status_event'),
  'ZD403: append-only row', 'the trail is never emptied');

CREATE FUNCTION pg_temp.purge(p_role text, p_cut text) RETURNS text
LANGUAGE sql AS $$
  SELECT pg_temp.ask_as(p_role, 'anon', format('SELECT identity.purge_problem_reports(%s)::text', p_cut))
$$;
SELECT is(pg_temp.purge('ductus_retention', c.cut), 'ZD422: invalid input', c.what)
FROM (VALUES
  ('NULL', 'no cut is refused'),
  ($$'infinity'$$, 'an infinite cut is refused'),
  ($$now() - interval '179 days'$$, 'a cut inside the 180 days is refused'),
  ($$now()$$, 'now is refused')
) AS c (cut, what);
SELECT matches(pg_temp.purge(r.role, $$now() - interval '180 days'$$),
  '^42501: permission denied for (function purge_problem_reports|schema identity)$', r.role || ' cannot purge')
FROM unnest(ARRAY['ductus_app', 'ductus_worker', 'ductus_auth', 'ductus_problem_report_reader']) AS r (role);
SELECT is((SELECT count(*) FROM identity.problem_report), 9::bigint, 'nothing went before the purge');

SELECT is(pg_temp.purge('ductus_retention', $$now() - interval '180 days'$$), '2',
  'the purge removes the two reports older than 180 days, of either institution');
SELECT is((SELECT count(*) FROM identity.problem_report
            WHERE reference IN (SELECT val FROM ref WHERE name IN ('r_iva', 'r_tomo'))), 0::bigint,
  'both old reports are gone');
SELECT is((SELECT count(*) FROM identity.problem_report_status_event s
            WHERE NOT EXISTS (SELECT 1 FROM identity.problem_report p WHERE p.id = s.report_id)), 0::bigint,
  'with their state rows');
SELECT is((SELECT string_agg(s.status, ',') FROM identity.problem_report_status_event s
             JOIN identity.problem_report p ON p.id = s.report_id
            WHERE p.reference = (SELECT val FROM ref WHERE name = 'r_ana')), 'resolved',
  'the report of 170 days stays with its state');
SELECT is((SELECT count(*) FROM identity.problem_report), 7::bigint, 'every younger report stays');
SELECT is(pg_temp.purge('ductus_retention', $$now() - interval '180 days'$$), '0', 'a second run removes nothing');
SELECT is(pg_temp.ask('iva', format($q$ SELECT count(*)::text FROM identity.routed_problem_reports()
                                        WHERE reference = %L $q$, (SELECT val FROM ref WHERE name = 'r_iva'))),
  '0', 'a removed report is no longer read');

SELECT * FROM finish();
ROLLBACK;
