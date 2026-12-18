-- SRV-IZVJESCA-USTANOVE-DODATAK (Studio II, owner 13. 12. 2026.): the report
-- for the dean's office by study programme (app.read_thesis_report_filtered).
-- The filter by week is a later task (Ductus#2074 c.7826796409). Same invented personas as
-- 250-thesis-report.sql: ms1 Marko mentors Ana (master thesis), ms2 Vesna
-- mentored Dora, ms3 Nina mentors Boris; Iva is the administrator of fak-a,
-- Lea of fak-b (no works). The access matrix is in
-- 366-institution-reports-admin-only.sql; the hiding of the groups below five
-- is the server's (server/database/thesis-overview/report.ts), the function
-- returns raw counts per group to the server only.
BEGIN;
SET LOCAL lc_messages TO 'C';
\ir fixtures/evidence-acceptance.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED;
\ir fixtures/mentorship.inc
SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE;
SELECT no_plan();

SELECT ok(NOT has_function_privilege(r, 'app.read_thesis_report_filtered(text,text)', 'EXECUTE'),
          r || ' cannot call the filtered report')
  FROM (VALUES ('ductus_worker'), ('ductus_evidence'), ('public')) AS x(r);
SELECT ok(has_function_privilege('ductus_app', 'app.read_thesis_report_filtered(text,text)', 'EXECUTE'),
          'the web role calls the filtered report');
SELECT is((SELECT count(*)::int FROM pg_proc p WHERE p.proname = 'read_thesis_report_filtered'
            AND (pg_get_functiondef(p.oid) ~* 'insert into|update |delete from')), 0, 'the filtered report writes nowhere');
SELECT is((SELECT count(*)::int FROM pg_proc p, unnest(p.proargnames) n
            WHERE p.proname = 'read_thesis_report_filtered'
              AND n ~* 'name|student|mentor|user|ai_|risk|rank|minute|duration|time'),
  0, 'no output column names a person, AI or time');

-- One text per call: every row as year/programme/dimension/group/counts.
CREATE FUNCTION pg_temp.rows(p_actor text, p_programme text DEFAULT NULL)
RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.ask(p_actor, format($q$
    SELECT coalesce(string_agg(academic_year || '/' || coalesce(programme, '-') || '/' || dimension || '/' || group_key
             || '/' || works || '/' || submitted || '/' || defended || '/' || courses || '/' || active_assignments,
             ',' ORDER BY academic_year, dimension, group_key, programme NULLS FIRST), 'empty')
      FROM app.read_thesis_report_filtered(NULL, %L) $q$, p_programme))
$$;
-- The function takes the year and the programme only: no week.
SELECT is((SELECT pronargs::int FROM pg_proc WHERE proname = 'read_thesis_report_filtered'), 2,
  'the filtered report takes two arguments: year and programme');

-- 1. Summed over the programmes, every group is the one of app.read_thesis_report.
SELECT is(
  pg_temp.ask('iva', $q$
    SELECT string_agg(x, ',' ORDER BY x) FROM (
      SELECT academic_year || '/' || dimension || '/' || group_key || '/' || coalesce(group_start::text, '') || '/'
             || sum(works) || '/' || sum(submitted) || '/' || sum(defended) || '/' || sum(courses) || '/'
             || sum(active_assignments) AS x
        FROM app.read_thesis_report_filtered(NULL, NULL)
       GROUP BY academic_year, dimension, group_key, group_start) s $q$),
  pg_temp.ask('iva', $q$
    SELECT string_agg(x, ',' ORDER BY x) FROM (
      SELECT academic_year || '/' || dimension || '/' || group_key || '/' || coalesce(group_start::text, '') || '/'
             || works || '/' || submitted || '/' || defended || '/' || courses || '/' || active_assignments AS x
        FROM app.read_thesis_report(NULL)) s $q$),
  'summed over the programmes, the counts are those of the report');

-- 2. The programme of a work is the level of study of its student, unknown
-- without one; only the row of the courses has none.
SELECT is(pg_temp.ask('iva', $q$SELECT string_agg(DISTINCT coalesce(programme, '-'), ',')
                                 FROM app.read_thesis_report_filtered(NULL, NULL)$q$),
  '-,unknown', 'with no level of study every work is unknown');
INSERT INTO identity.student_study_status (user_id, institution_id, source, study_level, year_of_study, program_years)
VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), 'aai', 'graduate', 1, 2);
SELECT is(pg_temp.ask('iva', $q$SELECT string_agg(group_key || '=' || works, ',' ORDER BY group_key)
                                 FROM app.read_thesis_report_filtered(NULL, NULL)
                                WHERE dimension = 'work_type' AND programme = 'graduate'$q$),
  'master_thesis=1', 'Ana''s master thesis is of the graduate programme');
SELECT is(pg_temp.ask('iva', $q$SELECT count(*) FROM app.read_thesis_report_filtered(NULL, NULL)
                                WHERE programme IS NULL AND (works + submitted + defended) > 0$q$),
  '0', 'the row of the courses counts no work');
SELECT is(pg_temp.ask('iva', $q$SELECT count(*) FROM app.read_thesis_report_filtered(NULL, NULL)
                                WHERE programme IS NOT NULL AND (courses + active_assignments) > 0$q$),
  '0', 'a row of works counts no course');
-- The programme argument is judged only: every programme comes back (the
-- server hides over all of them, then cuts out the asked one).
SELECT is(pg_temp.rows('iva', 'integrated'), pg_temp.rows('iva'), 'the programme judges, it does not filter');
-- Another faculty sees none of it.
SELECT is(pg_temp.ask('lea', $q$SELECT coalesce(sum(works), 0) FROM app.read_thesis_report_filtered(NULL, 'graduate')$q$),
  '0', 'the administrator of fak-b counts no work of fak-a');

-- 3. The stage of now: a defence recorded now is in the counts.
SELECT is(substr(pg_temp.ask('ana', format('SELECT outcome FROM app.open_student_work(%L::uuid)', pg_temp.id('zm1'))), 1, 8),
  'opened', 'Ana opens her mentored work');
SELECT is(pg_temp.ask('marko', format('SELECT stage FROM app.set_work_thesis_stage(%L, %L, %L::timestamptz)',
  (SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
    WHERE p.principal_id = pg_temp.id('ana') AND p.assignment_id = pg_temp.id('zm1')),
  'defended', '2026-12-02T09:30:00Z')), 'defended', 'Marko marks the work as defended');
SELECT is(pg_temp.ask('iva', $q$SELECT programme || '/' || works || '/' || submitted || '/' || defended
                                 FROM app.read_thesis_report_filtered(NULL, NULL)
                                WHERE dimension = 'stage' AND group_key = 'defended'$q$),
  'graduate/1/1/1', 'the defended work is counted in its programme');
SELECT is(pg_temp.rows('ana', 'graduate'), 'ZD403: forbidden', 'a programme is 403 for one who is no administrator');
SELECT is(pg_temp.rows('iva', 'master'), 'ZD422: invalid input', 'a programme outside the list is 422');

SELECT * FROM finish();
ROLLBACK;
