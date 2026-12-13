-- SRV-IZVJESCA-USTANOVE-CSV (owner decisions 12. and 13. 12. 2026.): the
-- aggregate reports of an institution for its administrator. Only a confirmed
-- administrator reads them, only for the own institution; a group of fewer
-- than five students never leaves the database, a subtotal from 1 to 4 is
-- empty, and every export leaves a record. Every account, work and text is
-- invented; the evidence rows are written with foreign keys off
-- (session_replication_role), so only the counted columns matter. Personas of
-- institution.inc.
BEGIN;
\ir fixtures/institution.inc
SET LOCAL lc_messages TO 'C';
SELECT no_plan();

-- The week under test: two weeks before the current one (Zagreb), and its label.
CREATE TEMP TABLE wk AS
SELECT d AS monday, d::timestamp AT TIME ZONE 'Europe/Zagreb' AS start_at, to_char(d, 'IYYY-"W"IW') AS label,
       to_char(date_trunc('week', now() AT TIME ZONE 'Europe/Zagreb')::date, 'IYYY-"W"IW') AS current_label
  FROM (SELECT date_trunc('week', now() AT TIME ZONE 'Europe/Zagreb')::date - 14 AS d) x;
GRANT SELECT ON wk TO PUBLIC;
INSERT INTO ref SELECT 'week', label FROM wk;
INSERT INTO ref SELECT 'current_week', current_label FROM wk;
INSERT INTO ref SELECT 'prev_week', to_char(monday - 7, 'IYYY-"W"IW') FROM wk;
-- Every account exists since long before the week under test.
UPDATE identity.user_account SET created_at = now() - interval '400 days';

-- 1. Privileges.
SELECT ok(p.prosecdef AND 'search_path=""' = ANY(p.proconfig), f || ': definer with an empty path')
  FROM unnest(ARRAY['app.institution_report_activity(text,text)', 'app.institution_report_totals(text,text)',
                    'app.institution_report_mentor_workload(text)',
                    'app.report_evidence_weeks(timestamp with time zone,timestamp with time zone)']) f
  JOIN pg_proc p ON p.oid = to_regprocedure(f);
SELECT bag_eq(
  $$ SELECT r.rolname || ' ' || f
     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
           UNION ALL SELECT 'public') r
     CROSS JOIN unnest(ARRAY['app.institution_report_activity(text,text)', 'app.institution_report_totals(text,text)',
                             'app.institution_report_mentor_workload(text)',
                             'app.report_evidence_weeks(timestamp with time zone,timestamp with time zone)',
                             'identity.report_students(timestamp with time zone)',
                             'identity.report_activity_at(timestamp with time zone,date,text)',
                             'identity.report_totals_at(timestamp with time zone,date,text)',
                             'identity.report_mentor_workload_rows(text)',
                             'identity.report_record_export(text,text,text,integer)',
                             'identity.report_week_start(text,timestamp with time zone)',
                             'identity.report_check_programme(text)', 'identity.report_cutoff()',
                             'identity.report_programmes()']) f
     WHERE has_function_privilege(r.rolname, f, 'EXECUTE')
       AND (SELECT proowner FROM pg_proc WHERE oid = to_regprocedure(f)) <> to_regrole(r.rolname) $$,
  ARRAY['ductus_app app.institution_report_activity(text,text)', 'ductus_app app.institution_report_totals(text,text)',
        'ductus_app app.institution_report_mentor_workload(text)',
        'ductus_identity app.report_evidence_weeks(timestamp with time zone,timestamp with time zone)'],
  'only ductus_app calls the three exports, only the identity owner the evidence part, nobody the helpers'
);
SELECT is(
  (SELECT string_agg(p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner), ', ' ORDER BY p.oid::regprocedure::text)
     FROM pg_proc p WHERE p.oid IN ('app.institution_report_activity(text,text)'::regprocedure,
                                    'app.report_evidence_weeks(timestamptz,timestamptz)'::regprocedure)),
  'app.institution_report_activity(text,text) ductus_identity, '
  'app.report_evidence_weeks(timestamp with time zone,timestamp with time zone) ductus_evidence',
  'the exports belong to the identity owner, the evidence part to the evidence owner');
SELECT is(
  ARRAY(SELECT unnest(p.proargnames) FROM pg_proc p WHERE p.oid = to_regprocedure(f)), cols,
  f || ': no account, name, course, assignment, work or text')
  FROM (VALUES
    ('app.institution_report_activity(text,text)',
     ARRAY['p_week', 'p_programme', 'as_of', 'week', 'programme', 'students', 'started', 'writing', 'submitted']),
    ('app.institution_report_totals(text,text)',
     ARRAY['p_week', 'p_programme', 'as_of', 'week', 'programme', 'students', 'started', 'writing', 'submitted']),
    ('app.institution_report_mentor_workload(text)',
     ARRAY['p_programme', 'as_of', 'programme', 'mentors', 'mentees', 'awaiting_review'])
  ) AS c (f, cols);
SELECT ok(c.relrowsecurity AND c.relforcerowsecurity, 'the export record has forced RLS')
  FROM pg_class c WHERE c.oid = 'audit.institution_report_export'::regclass;
SELECT is_empty(
  $$ SELECT r.rolname || ' ' || p
     FROM (SELECT rolname::text FROM pg_roles WHERE rolname LIKE 'ductus\_%' AND NOT rolcanlogin
                                                AND rolname <> 'ductus_identity'
           UNION ALL SELECT 'public') r
     CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
     WHERE has_table_privilege(r.rolname, 'audit.institution_report_export', p) $$,
  'nobody but the owner holds a privilege on the export record');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM audit.institution_report_export $$),
  '42501: permission denied for schema audit', 'the web role cannot read the export record');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.report_evidence_weeks('-infinity', now()) $$),
  '42501: permission denied for function report_evidence_weeks', 'nor the evidence part');

-- 2. Who reads: a confirmed administrator, own institution; bad filters are ZD422.
SELECT is(pg_temp.ask(c.actor, 'SELECT count(*)::text FROM app.institution_report_totals(NULL, NULL)'), c.result,
  format('%s exports the totals: %s', c.actor, c.result))
FROM (VALUES
  ('iva', '0'), ('lea', '0'), ('vesna', 'ZD403: forbidden'), ('marko', 'ZD403: forbidden'),
  ('ana', 'ZD403: forbidden'), ('boris', 'ZD403: forbidden'), ('nina', 'ZD403: forbidden'),
  ('petra', 'ZD403: forbidden'), ('tomo', 'ZD403: forbidden'),
  ('anon', 'ZD401: not authenticated'), ('closed', 'ZD401: not authenticated'),
  ('expired', 'ZD401: not authenticated'), ('unknown', 'ZD401: not authenticated')
) AS c (actor, result);
SELECT is(pg_temp.ask('vesna', 'SELECT count(*)::text FROM app.institution_report_activity(NULL, NULL)'),
  'ZD403: forbidden', 'a teacher cannot export the activity');
SELECT is(pg_temp.ask('ana', 'SELECT count(*)::text FROM app.institution_report_mentor_workload(NULL)'),
  'ZD403: forbidden', 'a student cannot export the mentor workload');
SELECT is(pg_temp.ask('iva', format('SELECT count(*)::text FROM app.institution_report_activity(%L, NULL)', c.week)),
  'ZD422: invalid input', format('week %s is refused', c.week))
FROM (VALUES ('2026-W54'), ('2026-W00'), ('2026-50'), ('2026-w50'), (' 2026-W50'), ('3026-W10'), ('')) AS c (week);
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.institution_report_totals({current_week}, NULL)'),
  'ZD422: invalid input', 'the current week has not ended and is refused');
SELECT is(pg_temp.ask('iva', format('SELECT count(*)::text FROM app.institution_report_totals(NULL, %L)', c.programme)),
  'ZD422: invalid input', format('programme %s is refused', c.programme))
FROM (VALUES ('all'), ('Graduate'), ('master'), ('')) AS c (programme);
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.institution_report_mentor_workload({week})'),
  'ZD422: invalid input', 'the mentor workload takes no week, a week as programme is refused');

-- Refusals record nothing; the successful reads above recorded one each.
SELECT is((SELECT string_agg(concat_ws(' ', p.name, e.report, coalesce(e.week, '-'), coalesce(e.programme, '-'),
                                       e.row_count, e.institution_id = p.institution_id), ', ' ORDER BY p.name)
             FROM audit.institution_report_export e JOIN person p ON p.id = e.exported_by),
  'iva totals - - 0 t, lea totals - - 0 t',
  'each export is recorded with who, which report, which filters, how many rows; no refusal is recorded');

-- 3. A group of four students never leaves the database. fak-a has four
-- students now (Ana, Dora, Boris and Nina, whose teacher role nobody confirmed);
-- the others are staff. Ana and Dora submit in the week under test.
SET LOCAL session_replication_role = replica;
CREATE FUNCTION pg_temp.submit(p_student text, p_at timestamptz) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO evidence.submission (id, submission_request_id, institution_id, principal_id, assignment_id,
    assignment_version, revision, artifact_hash, requested_at, due_at, recorded_at)
  SELECT gen_random_uuid(), gen_random_uuid(), p.institution_id, p.id, pg_temp.id('z1'),
         1, 1, repeat('b', 64), p_at, p_at + interval '5 days', p_at
    FROM person p WHERE p.name = p_student
$$;
CREATE FUNCTION pg_temp.start(p_student text, p_at timestamptz) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id, created_at)
  SELECT 'p-' || p.name || '-' || extract(epoch FROM p_at)::bigint, p.institution_id, pg_temp.id('z1'), p.id, p_at
    FROM person p WHERE p.name = p_student;
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash, created_at)
  SELECT 'd-' || p.name || '-' || extract(epoch FROM p_at)::bigint, p.institution_id,
         'p-' || p.name || '-' || extract(epoch FROM p_at)::bigint, p.id, repeat('c', 64), p_at
    FROM person p WHERE p.name = p_student;
$$;
CREATE FUNCTION pg_temp.write(p_student text, p_doc_at timestamptz, p_revision bigint, p_at timestamptz) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id,
                                          content_hash, created_at)
  SELECT 'd-' || p.name || '-' || extract(epoch FROM p_doc_at)::bigint, p.institution_id, p_revision,
         CASE WHEN p_revision > 0 THEN p_revision - 1 END, p.id,
         repeat('e', 64), p_at
    FROM person p WHERE p.name = p_student
$$;
SELECT pg_temp.submit('ana', (SELECT start_at FROM wk) + interval '2 days');
SELECT pg_temp.submit('dora', (SELECT start_at FROM wk) + interval '3 days');

SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.institution_report_activity(NULL, NULL)'), '0',
  'four students: no row of the activity, in any week or programme');
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.institution_report_activity({week}, NULL)'), '0',
  'nor in the week under test');
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.institution_report_totals({week}, NULL)'), '0',
  'four students: no totals either');

-- 4. A fifth student makes the group visible; subtotals from 1 to 4 stay empty.
INSERT INTO person VALUES ('ema', '00000000-0000-4000-8000-000000000111', pg_temp.id('fak_a'), 'fak-a'),
                          ('ivo', '00000000-0000-4000-8000-000000000112', pg_temp.id('fak_a'), 'fak-a'),
                          ('mia', '00000000-0000-4000-8000-000000000113', pg_temp.id('fak_a'), 'fak-a'),
                          ('luka', '00000000-0000-4000-8000-000000000114', pg_temp.id('fak_a'), 'fak-a');
INSERT INTO ref SELECT name, id::text FROM person WHERE name IN ('ema', 'ivo', 'mia', 'luka');
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id, created_at)
SELECT id, institution_id, 'https://issuer.test', 'sub-' || name, name || '@' || faculty || '.example',
       now() - interval '400 days'
  FROM person WHERE name = 'ema';
INSERT INTO identity.student_affiliation (user_id, institution_id) SELECT id, institution_id FROM person WHERE name = 'ema';

SELECT is(pg_temp.ask('iva', $$ SELECT concat_ws(' ', week = {week}, programme, students, coalesce(started::text, '-'),
                                                  coalesce(writing::text, '-'), coalesce(submitted::text, '-'))
                                 FROM app.institution_report_activity({week}, NULL) $$),
  't unknown 5 0 0 -',
  'five students of an unknown programme: the row appears; two submissions are a subtotal under five, empty');
SELECT is(pg_temp.ask('iva', $$ SELECT concat_ws(' ', coalesce(week, '-'), coalesce(programme, '-'), students,
                                                  started, writing, coalesce(submitted::text, '-'))
                                 FROM app.institution_report_totals(NULL, NULL) $$),
  '- - 5 0 0 -', 'the totals over all the time: five students, two submissions hidden');
SELECT is(pg_temp.ask('iva', $$ SELECT concat_ws(' ', count(*), count(DISTINCT week), min(programme), max(programme),
                                                  bool_and(as_of = date_trunc('week', statement_timestamp(), 'Europe/Zagreb')))
                                 FROM app.institution_report_activity(NULL, NULL) $$),
  '52 52 unknown unknown t',
  'without a week: the 52 complete weeks before the current one, only the programme with five students');
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(week, ',' ORDER BY week) = string_agg(week, ',')
                                 FROM app.institution_report_activity(NULL, NULL) $$),
  'true', 'the weeks come in order');

-- Three more submissions, starts and writing in the same week, and events outside it.
SELECT pg_temp.submit(s, (SELECT start_at FROM wk) + interval '4 days') FROM unnest(ARRAY['boris', 'nina', 'ema']) s;
SELECT pg_temp.start(s, (SELECT start_at FROM wk) + interval '1 day')
  FROM unnest(ARRAY['ana', 'dora', 'boris', 'nina', 'ema']) s;
-- Revision 0 never counts as writing; four writers stay hidden.
SELECT pg_temp.write(s, (SELECT start_at FROM wk) + interval '1 day', 0, (SELECT start_at FROM wk) + interval '1 day')
  FROM unnest(ARRAY['ana', 'dora', 'boris', 'nina', 'ema']) s;
SELECT pg_temp.write(s, (SELECT start_at FROM wk) + interval '1 day', 1, (SELECT start_at FROM wk) + interval '2 days')
  FROM unnest(ARRAY['ana', 'dora', 'boris', 'nina']) s;
-- A submission in the current week and one of the week before never reach the week under test.
SELECT pg_temp.submit('ana', date_trunc('week', now(), 'Europe/Zagreb') + interval '1 hour');
SELECT pg_temp.submit('ana', (SELECT start_at FROM wk) - interval '1 hour');
-- A staff account's events never count.
SELECT pg_temp.submit('vesna', (SELECT start_at FROM wk) + interval '4 days');

SELECT is(pg_temp.ask('iva', $$ SELECT concat_ws(' ', students, started, coalesce(writing::text, '-'), submitted)
                                 FROM app.institution_report_activity({week}, NULL) $$),
  '5 5 - 5',
  'five submitted and started in the week; four writers (revision 0 never counts) stay hidden');
SELECT is(pg_temp.ask('iva', $$ SELECT concat_ws(' ', students, coalesce(started::text, '-'), coalesce(writing::text, '-'),
                                                  coalesce(submitted::text, '-'))
                                 FROM app.institution_report_activity(NULL, NULL)
                                WHERE week = {prev_week} $$),
  '5 0 0 -', 'the week before has Ana''s one late-night submission only, hidden');
SELECT is(pg_temp.ask('iva', $$ SELECT concat_ws(' ', students, started, coalesce(writing::text, '-'), submitted)
                                 FROM app.institution_report_totals(NULL, NULL) $$),
  '5 5 - 5', 'the totals count each student once over all the time; the current week is left out');

-- A shared team document: its revisions carry the holder (Ana) as principal,
-- the member who sent each one is in evidence.segment_author. Dora and Ema
-- write in Ana's team document, so five students wrote that week.
INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id,
                                        content_hash, created_at)
SELECT 'd-ana-' || extract(epoch FROM (SELECT start_at FROM wk) + interval '1 day')::bigint, pg_temp.id('fak_a'),
       r.n, r.n - 1, pg_temp.id('ana'), repeat('f', 64), (SELECT start_at FROM wk) + interval '3 days'
  FROM (VALUES (2), (3)) AS r (n);
INSERT INTO evidence.segment_author (segment_id, evidence_package_id, institution_id, document_id, revision, author_id)
SELECT 's-' || r.n, 'e-team', pg_temp.id('fak_a'),
       'd-ana-' || extract(epoch FROM (SELECT start_at FROM wk) + interval '1 day')::bigint, r.n, pg_temp.id(r.who)
  FROM (VALUES (2, 'dora'), (3, 'ema')) AS r (n, who);
SELECT is(pg_temp.ask('iva', $$ SELECT concat_ws(' ', students, started, writing, submitted)
                                 FROM app.institution_report_activity({week}, NULL) $$),
  '5 5 5 5',
  'a team document''s revision counts for the member who sent it (Ema), not for the holder');

-- 5. The programme filter: five graduate students make a graduate group, and
-- the unknown programme falls under five.
INSERT INTO identity.student_study_status (user_id, institution_id, source, study_level, year_of_study, program_years)
SELECT p.id, p.institution_id, 'isvu', 'graduate', 1, 2
  FROM person p WHERE p.name IN ('ana', 'dora', 'boris', 'nina', 'ema');
SELECT is(pg_temp.ask('iva', $$ SELECT concat_ws(' ', programme, students, started, submitted)
                                 FROM app.institution_report_activity({week}, NULL) $$),
  'graduate 5 5 5', 'the group moves to the graduate programme');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.institution_report_activity({week}, 'undergraduate') $$),
  '0', 'no undergraduate group');
SELECT is(pg_temp.ask('iva', $$ SELECT concat_ws(' ', programme, students) FROM app.institution_report_totals({week}, 'graduate') $$),
  'graduate 5', 'the totals of one programme in one week');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.institution_report_totals({week}, 'unknown') $$),
  '0', 'the unknown programme has no student left: no totals');
UPDATE identity.student_study_status SET study_level = 'undergraduate'
 WHERE user_id = pg_temp.id('ema');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.institution_report_activity({week}, NULL) $$),
  '0', 'four graduate and one undergraduate student: no programme row at all');
SELECT is(pg_temp.ask('iva', $$ SELECT concat_ws(' ', students, started, submitted) FROM app.institution_report_totals({week}, NULL) $$),
  '5 5 5', 'the totals of the institution still have five');

-- 6. Another institution sees nothing of fak-a.
SELECT is(pg_temp.ask('lea', $$ SELECT concat_ws(' ', (SELECT count(*) FROM app.institution_report_activity(NULL, NULL)),
                                                  (SELECT count(*) FROM app.institution_report_totals(NULL, NULL)),
                                                  (SELECT count(*) FROM app.institution_report_mentor_workload(NULL))) $$),
  '0 0 0', 'fak-b, with one student, exports no row and nothing of fak-a');

-- 7. The mentor workload: groups of the mentored students, never a mentor's name.
INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id, created_at)
SELECT id, institution_id, 'https://issuer.test', 'sub-' || name, name || '@' || faculty || '.example',
       now() - interval '400 days'
  FROM person WHERE name IN ('ivo', 'mia', 'luka');
INSERT INTO identity.student_affiliation (user_id, institution_id)
SELECT id, institution_id FROM person WHERE name IN ('ivo', 'mia', 'luka');
INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type, started_at, ended_at)
SELECT gen_random_uuid(), pg_temp.id('fak_a'), pg_temp.id(m.mentor), pg_temp.id(m.student), 'master_thesis',
       now() - interval '30 days', CASE WHEN m.ended THEN now() - interval '1 day' END
FROM (VALUES ('vesna', 'ana', false), ('vesna', 'dora', false), ('vesna', 'boris', false),
             ('marko', 'nina', false), ('marko', 'ivo', true)) AS m (mentor, student, ended);
SELECT is(pg_temp.ask('iva', 'SELECT count(*)::text FROM app.institution_report_mentor_workload(NULL)'), '0',
  'four mentored students (one mentorship ended): no row');
INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type, started_at)
SELECT gen_random_uuid(), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('mia'), 'master_thesis',
       now() - interval '30 days';
SELECT is(pg_temp.ask('iva', $$ SELECT string_agg(concat_ws(' ', programme, coalesce(mentors::text, '-'), mentees,
                                                             awaiting_review), ', ')
                                 FROM app.institution_report_mentor_workload(NULL) $$),
  'all - 5 0',
  'five mentored students: the row for all of them; no programme has five (four graduate, one unknown), two mentors hidden');
SELECT is(pg_temp.ask('iva', $$ SELECT count(*)::text FROM app.institution_report_mentor_workload('graduate') $$),
  '0', 'the graduate programme alone has four mentored students: no row');

-- 8. The record of every export, and it cannot be changed.
SELECT is((SELECT string_agg(concat_ws(' ', e.report, coalesce((e.week = (SELECT label FROM wk))::text, '-'),
                                       coalesce(e.programme, '-'), e.row_count), ', ' ORDER BY e.exported_at, e.id)
             FROM audit.institution_report_export e WHERE e.exported_by = pg_temp.id('iva')
              AND e.report = 'mentor-workload'),
  'mentor-workload - - 0, mentor-workload - - 1, mentor-workload - graduate 0',
  'every export of the mentor workload is recorded, also one with no row');
SELECT is((SELECT count(*)::text FROM audit.institution_report_export e WHERE e.exported_by = pg_temp.id('iva')),
  '21', 'every successful export of the administrator is recorded once');
SELECT is((SELECT count(*)::text FROM audit.institution_report_export e WHERE e.exported_by = pg_temp.id('lea')
             AND e.institution_id = pg_temp.id('fak_b')),
  '4', 'the other administrator''s exports are recorded under the other institution');
SET LOCAL session_replication_role = origin;
SELECT throws_ok($$ UPDATE audit.institution_report_export SET row_count = 9 $$, NULL, NULL,
  'the record cannot be changed');
SELECT throws_ok($$ DELETE FROM audit.institution_report_export $$, NULL, NULL, 'nor deleted');

-- The helpers read the institution from the session alone.
SELECT is(pg_temp.ask_as('ductus_identity', 'anon', $$ SELECT count(*)::text FROM identity.report_students(now()) $$),
  '0', 'without a session the helper has no institution and counts nobody');
SELECT is(pg_temp.ask_as('ductus_identity', 'anon',
  $$ SELECT count(*)::text FROM app.report_evidence_weeks('-infinity', now()) $$),
  '0', 'nor the evidence part');

SELECT * FROM finish();
ROLLBACK;
