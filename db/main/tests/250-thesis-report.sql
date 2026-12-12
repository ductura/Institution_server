-- NF-A-IZVJESCE-DEKANAT-SRV: the counts per group for the dean's office.
-- Same invented personas as 249-thesis-overview.sql: ms1 Marko mentors Ana
-- (master thesis), ms2 Vesna mentored Dora, ms3 Nina mentors Boris; Iva is the
-- administrator of fak-a, Lea of fak-b (no works). The functions are read only
-- and return raw counts per group only: no column names a person.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

SELECT ok(NOT has_function_privilege(r, 'app.read_thesis_report(text)', 'EXECUTE'), r || ' cannot call the report')
  FROM (VALUES ('ductus_worker'), ('ductus_evidence'), ('public')) AS x(r);
SELECT ok(has_function_privilege('ductus_app', 'app.read_thesis_report(text)', 'EXECUTE'), 'the web role calls the report');
SELECT is((SELECT count(*)::int FROM pg_proc p WHERE p.proname = 'read_thesis_report'
            AND (pg_get_functiondef(p.oid) ~* 'insert into|update |delete from')), 0, 'the report writes nowhere');
-- No column of the report can name a person, an AI figure or a time.
SELECT is((SELECT count(*)::int FROM pg_proc p, unnest(p.proargnames) n
            WHERE p.proname = 'read_thesis_report' AND n ~* 'name|student|mentor|user|ai_|risk|rank|minute|duration|time'),
  0, 'no output column names a person, AI or time');

-- One text per call: dimension/group/works/submitted/defended, in a fixed order.
CREATE FUNCTION pg_temp.report(p_actor text, p_year text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(dimension || '/' || group_key || '/' || works || '/' || submitted || '/' || defended
             || '/' || courses || '/' || active_assignments, ',' ORDER BY dimension, group_key, group_start), 'empty')
      FROM app.read_thesis_report(%L) $q$, p_year))
$$;

-- Only the administrator reads; anyone else with a session is 403, no session 401.
SELECT is(pg_temp.report(a), 'ZD403: forbidden', a || ' is no administrator')
  FROM (VALUES ('ana'), ('marko'), ('vesna'), ('dora'), ('petra')) AS t(a);
SELECT is(pg_temp.report('anon'), 'ZD401: not authenticated', 'reading needs a session');

-- Three mentorships in fak-a: the stage dimension counts every one of them.
SELECT is(pg_temp.ask('iva', $q$SELECT sum(works) FROM app.read_thesis_report(NULL) WHERE dimension = 'stage'$q$), '3',
  'every work of fak-a is in one stage');
SELECT is(pg_temp.ask('iva', $q$SELECT sum(works) FROM app.read_thesis_report(NULL) WHERE dimension = 'work_type'$q$), '3',
  'every work of fak-a is of one kind');
SELECT is(pg_temp.ask('iva', $q$SELECT works FROM app.read_thesis_report(NULL) WHERE dimension = 'work_type' AND group_key = 'master_thesis'$q$),
  (SELECT count(*)::text FROM institution.mentorship WHERE institution_id = pg_temp.id('fak_a') AND work_type = 'master_thesis'),
  'the master theses of fak-a are counted');
-- The courses of the fixture are of the year 2026/2027.
SELECT is(pg_temp.ask('iva', $q$SELECT courses FROM app.read_thesis_report('2026/2027') WHERE dimension = 'academic_year'$q$),
  (SELECT count(*)::text FROM institution.course WHERE institution_id = pg_temp.id('fak_a') AND academic_year = '2026/2027'),
  'the courses of 2026/2027 are counted');
-- Another faculty sees none of it.
SELECT is(pg_temp.ask('lea', $q$SELECT count(*) FROM app.read_thesis_report(NULL) WHERE dimension <> 'academic_year'$q$), '0',
  'the administrator of fak-b sees no work of fak-a');
SELECT is(pg_temp.ask('lea', $q$SELECT coalesce(sum(works), 0) FROM app.read_thesis_report(NULL)$q$), '0', 'and counts none of its works');

-- Stage and exam term follow the defence.
SELECT is(substr(pg_temp.ask('ana', format('SELECT outcome FROM app.open_student_work(%L::uuid)', pg_temp.id('zm1'))), 1, 8),
  'opened', 'Ana opens her mentored work');
CREATE FUNCTION pg_temp.mdoc() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
   WHERE p.principal_id = pg_temp.id('ana') AND p.assignment_id = pg_temp.id('zm1')
$$;
SELECT is(pg_temp.ask('marko', format('SELECT stage FROM app.set_work_thesis_stage(%L, %L, %L::timestamptz)', pg_temp.mdoc(),
  'defended', '2026-12-02T09:30:00Z')), 'defended', 'Marko marks the work as defended');
SELECT is(pg_temp.ask('iva', $q$SELECT works || '/' || submitted || '/' || defended FROM app.read_thesis_report(NULL)
                                 WHERE dimension = 'work_type' AND group_key = 'master_thesis'$q$), (SELECT count(*)::text FROM institution.mentorship WHERE institution_id = pg_temp.id('fak_a') AND work_type = 'master_thesis')
  || '/1/1', 'handed in and defended');
SELECT is(pg_temp.ask('iva', $q$SELECT works FROM app.read_thesis_report(NULL) WHERE dimension = 'stage' AND group_key = 'defended'$q$),
  '1', 'one work is defended');
SELECT is(pg_temp.ask('iva', $q$SELECT count(*) FROM app.read_thesis_report(NULL) WHERE dimension = 'exam_term'$q$), '0',
  'with no exam term entered, no work is in a term');
INSERT INTO institution.faculty_exam_term (institution_id, name, starts_on, source_url, added_by)
VALUES (pg_temp.id('fak_a'), 'Zimski rok', DATE '2026-11-30', 'https://fak-a.example.invalid/rokovi', pg_temp.id('iva')),
       (pg_temp.id('fak_a'), 'Ljetni rok', DATE '2027-06-01', 'https://fak-a.example.invalid/rokovi', pg_temp.id('iva'));
SELECT is(pg_temp.ask('iva', $q$SELECT group_key || '/' || works || '/' || defended FROM app.read_thesis_report(NULL)
                                 WHERE dimension = 'exam_term'$q$), 'Zimski rok/1/1', 'the defence of 2 December is in the term that began 30 November');
SELECT is(pg_temp.ask('lea', $q$SELECT count(*) FROM app.read_thesis_report(NULL) WHERE dimension = 'exam_term'$q$), '0',
  'the terms of fak-a are not fak-b''s');

-- The term is in the academic year of the defence: a defence of 5 October
-- 2027 (2027/2028) is in no term of 2026/2027.
SELECT is(pg_temp.ask('marko', format('SELECT stage FROM app.set_work_thesis_stage(%L, %L, %L::timestamptz)', pg_temp.mdoc(),
  'defended', '2027-10-05T09:30:00Z')), 'defended', 'Marko moves the defence to October 2027');
SELECT is(pg_temp.ask('iva', $q$SELECT count(*) FROM app.read_thesis_report(NULL) WHERE dimension = 'exam_term'$q$), '0',
  'a term of the year before the defence holds no work');

-- Every academic year comes back whatever year is asked (the server hides
-- over all of them, then cuts out the asked one).
SELECT is(pg_temp.ask('iva', $q$SELECT count(*) FROM app.read_thesis_report('2026/2027')$q$),
  pg_temp.ask('iva', $q$SELECT count(*) FROM app.read_thesis_report(NULL)$q$), 'the argument judges the year, it does not filter');
SELECT is(pg_temp.ask('iva', $q$SELECT count(*) FROM app.read_thesis_report(NULL) WHERE dimension = 'academic_year' AND group_key <> academic_year$q$),
  '0', 'a year row is keyed by its own year');

-- The academic year begins on 1 October in Zagreb (UTC+2 then): 21:59:59Z on
-- 30 September is still 2025/2026, 22:00:00Z is 2026/2027.
UPDATE institution.mentorship SET started_at = '2026-09-30T21:59:59Z' WHERE id = pg_temp.id('ms2');
UPDATE institution.mentorship SET started_at = '2026-09-30T22:00:00Z' WHERE id = pg_temp.id('ms3');
UPDATE institution.mentorship SET started_at = '2026-11-02T10:00:00Z' WHERE id = pg_temp.id('ms1');
SELECT is(pg_temp.ask('iva', $q$SELECT string_agg(group_key || '=' || works, ',' ORDER BY group_key) FROM app.read_thesis_report(NULL)
                                 WHERE dimension = 'academic_year'$q$), '2025/2026=1,2026/2027=2', 'the year turns on 1 October in Zagreb');
SELECT is(pg_temp.ask('iva', $q$SELECT string_agg(academic_year || ':' || group_key, ',' ORDER BY academic_year) FROM app.read_thesis_report(NULL)
                                 WHERE dimension = 'work_type' AND group_key = 'bachelor_thesis'$q$), '2025/2026:bachelor_thesis',
  'the kinds of work are counted in the year of the work');
SELECT is(pg_temp.report('iva', '2025/2026') <> 'ZD404: no such academic year', true, 'a year with only a work is known');

-- Active assignments: those of the year's courses whose current version is not
-- past its due time. Z1 (K1) and Z2 (K2) are due in 30 days; Z2's new current
-- version was due yesterday, so one is left.
SELECT is(pg_temp.ask('iva', $q$SELECT active_assignments FROM app.read_thesis_report(NULL) WHERE dimension = 'academic_year' AND group_key = '2026/2027'$q$),
  '2', 'both open assignments of 2026/2027 are active');
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by)
VALUES (pg_temp.id('z2'), 2, 'Z2', 'Upute za izmišljeni zadatak.', 'essay', now() - interval '10 days', now() - interval '1 day',
        'prohibited', '{}', 'basic', false, pg_temp.id('marko'));
UPDATE institution.assignment SET current_version = 2 WHERE id = pg_temp.id('z2');
SELECT is(pg_temp.ask('iva', $q$SELECT active_assignments || '/' || courses FROM app.read_thesis_report(NULL) WHERE dimension = 'academic_year' AND group_key = '2026/2027'$q$),
  '1/2', 'an assignment past its due time is not active, its course still counts');

-- An academic year with no course and no work is 404; bad input is 422.
SELECT is(pg_temp.report('iva', '1999/2000'), 'ZD404: no such academic year', 'an unknown year is 404');
SELECT is(pg_temp.report('iva', y), 'ZD422: invalid input', 'year ' || y) FROM (VALUES ('2026'), ('2026/2028'), ('abcd/efgh'), (''), ('-')) AS t(y);
-- The server's cheap check of a bad query (the year '-'): the role comes first.
SELECT is(pg_temp.report('ana', '-'), 'ZD403: forbidden', 'a bad year is 403 for one who is no administrator');

SELECT * FROM finish();
ROLLBACK;
